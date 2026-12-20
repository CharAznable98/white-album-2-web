import assert from "node:assert/strict";

// Independent browser contexts can see different releases while Pages rolls out.
export async function expectBuild(page) {
  const expected=process.env.WA2_EXPECT_BUILD;
  if (!expected) return;
  const actual=await page.locator('meta[name="wa2-build"]').evaluateAll(nodes=>nodes[0]?.content);
  console.log(page.context().browser().browserType().name(),"build",actual);
  assert.equal(actual,expected,"unexpected deployment during rollout");
}
