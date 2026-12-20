"""Discover story witnesses from the original LSCR, then replay with the web Runner.

No web scenario data enters discovery. The independent LSCR reader supplies
normalized PCs and postfix words. Its non-story handler exclusions apply.
"""
import hashlib
import json
import subprocess
from collections import Counter, deque
from pathlib import Path
from game_paths import game_args, game_parser
from verify_routes import native, check, read_kcap

# Persistent predicates are discovered while evaluating expressions.
# New entries should be reviewed before widening the search state.
GATES = {0, 1, 4, 5}
DISPLAY = {"speaker", "filter", "line", "movie", "effect"}


def evaluate(words, g, pick, flags):
    """Execute the original postfix words, without the extracted AST."""
    stack = []
    i = 0
    while i < len(words):
        kind, arg = words[i:i+2]
        i += 2
        if kind == 1:
            stack.append(g[arg])
        elif kind == 2:
            check(arg == 0 and words[i:i+5] == (5,3,0,6,27), words)
            i += 5
            stack.append(pick)
        elif kind == 5:
            check(arg == 3, words)
            stack.append(words[i])
            i += 1
        elif kind == 4 and arg == 198:
            key = stack.pop()
            check(key in GATES, "unexpected flag predicate", key)
            stack.append(int(key in flags))
        elif kind == 6:
            right, left = stack.pop(), stack.pop()
            if arg == 8: value = left == right
            elif arg == 9: value = left < right
            elif arg == 10: value = left > right
            elif arg == 12: value = left >= right
            elif arg == 14: value = bool(left or right)
            elif arg == 16: value = left + right
            else: raise ValueError((arg, words))
            stack.append(int(value))
        else:
            raise ValueError(words)
    check(len(stack) == 1, words)
    return stack[0]


def load(game):
    data, items = read_kcap(game/"ck-gal.pak")
    files = {item.name:item for item in items}
    programs = {}
    for name in sorted(files):
        if not name.endswith(".bnr") or name[0] not in "1235":
            continue
        scene = name[:-4]
        script = files[name].payload(data)
        entries, _, rows = native(scene, script, files[scene+".txt"].payload(data), Counter())
        # Skip only presentation during discovery. Witness replay retains
        # every source line, speaker change and movie in original order.
        at = len(rows)
        jump = [at]
        for pc in reversed(range(len(rows))):
            if rows[pc][0] not in DISPLAY:
                at = pc
            jump.append(at)
        programs[scene] = (entries, rows, jump[::-1])
    return programs


def discover(programs):
    witnesses = {}
    seeds = {}
    starts = deque()
    seen_count = 0

    def enqueue(flags):
        gate = tuple(sorted(flags & GATES))
        if gate not in seeds:
            seeds[gate] = tuple(sorted(flags))
            starts.append(("1001", seeds[gate]))

    enqueue(set())
    starts.extend([("5000", ()), ("5100", ())])

    def run(start, initial, prefix="", trace=None):
        # Each search work item is a distinct interpreter snapshot. During
        # replay a forced prefix is completed with the first legal option.
        nonlocal seen_count
        todo = [(start, programs[start][0]["0"], [0]*29, 0, set(initial), (), "")]
        seen = set()
        while todo:
            scene, pc, g, pick, flags, stack, path = todo.pop()
            speaker = 0
            events = []

            def mark(key, via=None):
                if trace is None:
                    witnesses.setdefault(key, (start,initial,path if via is None else via))
                else:
                    trace["coverage"].add(key)

            def stop(kind, target):
                if trace is not None:
                    digest = hashlib.sha256("".join(events).encode("ascii")).hexdigest()
                    trace["steps"].append([scene,pc,kind,target,digest,g.copy(),pick,sorted(flags),list(stack)])
                    events.clear()

            for _ in range(5000):
                _, rows, jump = programs[scene]
                if trace is not None:
                    while pc < jump[pc]:
                        row = rows[pc]
                        if row[0] == "speaker": speaker = row[1]
                        elif row[0] == "line": events.append(f"{pc}:{row[1]}:{speaker},")
                        elif row[0] == "movie": events.append(f"m{pc},")
                        pc += 1
                else:
                    pc = jump[pc]
                row = rows[pc] if pc < len(rows) else ("end",)
                op = row[0]
                if op == "choice":
                    key = (scene,pc,tuple(g),pick,tuple(sorted(flags & GATES)),stack)
                    if trace is None:
                        if key in seen: break
                        seen.add(key)
                    options = []
                    for number, (_, flag, lock) in enumerate(row[1], 1):
                        check(flag in GATES or flag == 99, "choice gate", flag)
                        if (flag in flags if flag != 99 else not evaluate(lock,g,pick,flags)):
                            options.append(number)
                    check(options, scene,pc,path)
                    prefix_id = f"{scene}/{pc}"
                    stop("choice",options)
                    if trace is not None:
                        pick = int(prefix[len(path)]) if len(path)<len(prefix) else options[0]
                        check(pick in options, scene,pc,prefix,options)
                        path += str(pick)
                        mark(("pick", prefix_id, pick))
                        mark(("mask", prefix_id, tuple(options)))
                        pc += 1
                        continue
                    mark(("mask", prefix_id, tuple(options)))
                    for number in reversed(options):
                        via = path + str(number)
                        mark(("pick", prefix_id, number),via)
                        todo.append((scene,pc+1,g.copy(),number,flags.copy(),stack,via))
                    break
                if trace is not None and op in ("branch","flag","set","decrement"):
                    events.append(f"{op}{pc},")
                if op == "branch":
                    test = row[1]
                    passed = test is not None and evaluate(test,g,pick,flags) != 0
                    if test is not None: mark(("branch",scene,pc,passed))
                    pc = pc+1 if passed else row[2]
                    continue
                if op == "set":
                    w = row[1]
                    check(w[0]==1 and w[-2]==6 and w[-1] in (0,1),w)
                    g[w[1]] = (g[w[1]] if w[-1] else 0) + evaluate(w[2:-2],g,pick,flags)
                elif op == "flag":
                    w = row[1]
                    check(w[-5:-3]==(5,3) and w[-2:]==(4,199),w)
                    flag = evaluate(w[:-5],g,pick,flags)
                    if w[-3]: flags.add(flag)
                    else: flags.discard(flag)
                    if trace is None and flag in GATES: enqueue(flags)
                elif op == "decrement": pick -= 1
                elif op in ("goto","call","return","end"):
                    mark(("transfer",scene,pc))
                    if op == "end" or (op=="return" and not stack):
                        stop("end",None)
                        if trace is not None:
                            check(len(path)>=len(prefix),prefix,path)
                            trace["path"]=path
                        break
                    if op == "return":
                        target, dest, pick = stack[-1]
                        stack = stack[:-1]
                    else:
                        target = row[1]
                        dest = programs[target][0][str(row[2])]
                        stack = (*stack,(scene,pc+1,pick)) if op=="call" else ()
                        pick = 0
                    stop("goto",[target,dest])
                    scene,pc,speaker = target,dest,0
                    continue
                else: raise ValueError(row)
                pc += 1
            else: raise ValueError(("loop",scene,pc))
        seen_count += len(seen)

    while starts:
        run(*starts.popleft())
    print("Reachable persistent gates",list(seeds),"decision states",seen_count,flush=True)
    # Select long prefixes first. Never discard a witness until another
    # complete playthrough actually exercised the same edge.
    covered, examples = set(), []
    for goal,(start,flags,prefix) in sorted(witnesses.items(),key=lambda item:-len(item[1][2])):
        if goal in covered: continue
        trace = dict(start=start, flags=flags, coverage=set(), steps=[])
        run(start,flags,prefix,trace)
        covered.update(trace.pop("coverage"))
        examples.append(trace)
    check(covered == set(witnesses), "witness coverage", set(witnesses)-covered)
    counts = Counter(k[0] for k in covered)
    check(counts["pick"]==63 and counts["mask"]==43, "unexpected choice coverage", counts)
    print("Native coverage",dict(counts),len(examples),"complete runs",flush=True)
    return examples


if __name__ == "__main__":
    args = game_args(game_parser(__doc__))
    examples = discover(load(args.game))
    runner = Path(__file__).with_name("replay_playthroughs.mjs")
    subprocess.run(["node",str(runner),str(args.out)],input=json.dumps(examples).encode("ascii"),check=True)
