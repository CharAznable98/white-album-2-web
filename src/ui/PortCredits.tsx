import type { RefObject } from "react";
import { trapTab } from "./focus";

// Keep attribution visible even when the original manual hasn't been cached.
// The title test checks names, roles, and order against manual/thanks.htm.
const staff = [
  ["破解", "解析", "micjil & kid23"],
  ["翻译", "翻訳", "観月ココロ、ヒロ、加藤惠、玖伊緋夜、アギト、二律背反、风雅君、幽煌冥月 Tsubasa、fv、终极答案42"],
  ["校对", "校正", "fv、観月ココロ、SL、二律背反、玖伊緋夜、六一、蔷薇の婚礼、beefandman、终极答案42、aya"],
];

interface Props {
  lang:"cn"|"jp";
  close:()=>void;
  openManual:()=>void;
  manualLink:RefObject<HTMLButtonElement>;
}

export function PortCredits({lang,close,openManual,manualLink}:Props) {
  const jp=lang==="jp";
  return <div className="overlay" onClick={close} onKeyDown={trapTab}>
    <section className="panel port-credits" role="dialog" aria-modal="true" aria-labelledby="port-heading"
      lang={jp?"ja":"zh-CN"} onClick={e=>e.stopPropagation()}>
      <header>
        <h2 id="port-heading">{jp?"移植について":"移植说明"}</h2>
        <button autoFocus onClick={close}>{jp?"閉じる":"关闭"}</button>
      </header>
      <div className="port-body" tabIndex={0}>
        <dl>
          <dt>{jp?"移植開発":"移植开发"}</dt>
          <dd>
            <a href="https://github.com/CharAznable98" target="_blank" rel="noopener noreferrer"
              title={jp?"GitHub プロフィールを新しいウィンドウで開く":"在新窗口打开 GitHub 主页"}>CharAznable98</a>
          </dd>
          <dt>GitHub</dt>
          <dd>
            <a href="https://github.com/CharAznable98/white-album-2-web" target="_blank" rel="noopener noreferrer"
              title={jp?"GitHub リポジトリを新しいウィンドウで開く":"在新窗口打开 GitHub 仓库"}>white-album-2-web</a>
          </dd>
          <dt>{jp?"著作権":"版权所有"}</dt><dd>© Leaf</dd>
        </dl>
        <p>{jp?"『WHITE ALBUM 2』の原作およびゲーム素材の著作権は Leaf に帰属します。":
          "《WHITE ALBUM 2》原作及素材版权归 Leaf 所有。"}</p>
        <p>{jp?"本バージョンは学習用です。正規版をご購入ください。":"本版本仅供学习使用，请支持正版"}</p>
        <h3>{jp?"中国語版スタッフ":"汉化人员"}<small>© 2012 CK-GAL</small></h3>
        <dl>
          {staff.map(([cn,ja,names])=><div key={cn}>
            <dt>{jp?ja:cn}</dt><dd lang="zh-CN">
              {names.split("、").map((name,i,all)=><span key={name}>{name}{i+1<all.length?"、":""}</span>)}
            </dd>
          </div>)}
        </dl>
        <button ref={manualLink} className="port-manual" onClick={openManual}>
          {jp?"中国語マニュアルで担当一覧を見る":"在中文手册中查看分工"} <span aria-hidden="true">›</span>
        </button>
      </div>
    </section>
  </div>;
}
