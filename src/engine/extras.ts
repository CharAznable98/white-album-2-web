type Language = "cn" | "jp";

// The series titles and IC/CC editions come from manual/scenario2.htm and
// manual/scenario6.htm. The latter prints only the Japanese title, so the
// Chinese UI translates it alongside the original. Chapter headings are
// transcribed from the first line of each root and root_jp script.
export const extraSeries = [
  {
    edition: "IC",
    cn: "雪融化、然后直到再次飘落时",
    jp: "雪が解け、そして雪が降るまで",
    chapters: [
      { scene: "5000", cn: "序章　二年前", jp: "序章　二年前" },
      { scene: "5001", cn: "第一章　春", jp: "第一章　春" },
      { scene: "5002", cn: "第二章　夏", jp: "第二章　夏" },
      { scene: "5003", cn: "第三章　秋", jp: "第三章　秋" },
      { scene: "5004", cn: "终章　十一月", jp: "終章　十一月" },
    ],
  },
  {
    edition: "CC",
    cn: "忘记歌唱的偶像",
    jp: "歌を忘れた偶像",
    chapters: [
      { scene: "5100", cn: "序章　一个月后的，那个女孩", jp: "序章　一月後の、あの娘" },
      { scene: "5101", cn: "第一章　一年后的，那首歌", jp: "第一章　一年後の、あの歌" },
      { scene: "5102", cn: "第二章　两年后的，那场雪", jp: "第二章　二年後の、あの雪" },
      { scene: "5103", cn: "第三章　三年后的，那份思念", jp: "第三章　三年後の、あの想い" },
      { scene: "5104", cn: "终章　传达不到的声音", jp: "終章　届かない声" },
    ],
  },
] as const;

export function extraChapter(scene: string, lang: Language = "cn") {
  for (const series of extraSeries) {
    const entry = series.chapters.find(item => item.scene === scene);
    if (entry) return { series: series[lang], chapter: entry[lang] };
  }
  return null;
}
