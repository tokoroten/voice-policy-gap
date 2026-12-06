// 声を含む出力の置き場所を確かめる。
// リポジトリの中に書くなら data/local/ の下だけにする（.gitignore で Git から外れる場所）。
// ほかの場所（agent/results/ など）に書くと、声から作ったものが Git に入ったり、公開されたりするおそれがある。
// リポジトリの外（一時フォルダ、別のドライブの作業場所）は、この一式の Git とは関わらないので、そのまま通す。
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** リポジトリの一番上（このファイルの1つ上） */
export const REPO_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");

/** 声を含む出力の置き場所として使ってよいか。だめなら理由を返す */
export function privateOutProblem(path: string, root = REPO_ROOT, allow: string[] = ["data/local"]): string | undefined {
  const rel = relative(root, resolve(path)).replace(/\\/g, "/");
  if (rel === "" ) return "リポジトリの一番上そのもの";
  if (rel.startsWith("../") || rel === ".." || isAbsolute(rel)) return undefined; // リポジトリの外
  if (allow.some((a) => rel === a || rel.startsWith(a + "/"))) return undefined;
  return rel;
}

/** 声を含む出力の置き場所を確かめ、だめなら止める（書き始める前に呼ぶ） */
export function assertPrivateOut(path: string, what: string, example: string, allow: string[] = ["data/local"]): void {
  const p = privateOutProblem(path, REPO_ROOT, allow);
  if (p === undefined) return;
  throw new Error(`${what}（${p}）は、声から作ったものが入るので、リポジトリの中なら ${allow.map((a) => a + "/").join(" か ")} の下にしてください（Git から外れる場所）。例：${example}`);
}
