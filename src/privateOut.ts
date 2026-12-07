// 声を含む出力の置き場所を確かめる。
// リポジトリの中に書くなら data/local/ の下だけにする（.gitignore で Git から外れる場所）。
// ほかの場所（agent/results/ など）に書くと、声から作ったものが Git に入ったり、公開されたりするおそれがある。
// リポジトリの外（別のドライブ、同期されるフォルダなど）は、組織が声を置いてよいと認めた場所として
// data/local/private-dirs.txt に登録した場所の下だけ通す（1行に1つ。# から後は読まない）。
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 実際の場所（リンクやジャンクションの先）。まだ無いパスは、在る一番近い親の実際の場所に、残りをつなぐ */
export function realish(p: string): string {
  let cur = resolve(p);
  const rest: string[] = [];
  while (!existsSync(cur)) { const up = dirname(cur); if (up === cur) return resolve(p); rest.unshift(cur.slice(up.length).replace(/^[\\/]/, "")); cur = up; }
  try { return join(realpathSync.native(cur), ...rest); } catch { return resolve(p); }
}

/** リポジトリの一番上（このファイルの1つ上） */
export const REPO_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");

/** リポジトリの外で、声を置いてよいと登録した場所の一覧のファイル */
export const PRIVATE_DIRS_FILE = "data/local/private-dirs.txt";

/** 登録した場所（リポジトリの外）を読む */
export function registeredDirs(root = REPO_ROOT): string[] {
  const f = join(root, PRIVATE_DIRS_FILE);
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf-8").split(/\r?\n/).map((l) => l.replace(/#.*/, "").trim()).filter(Boolean).map((d) => realish(resolve(root, d)));
}

const under = (path: string, dir: string) => {
  const r = relative(dir, path);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

/** リポジトリの中の、ある場所の下か（例：agent/voice_result） */
export function isUnderRepo(path: string, dir: string, root = REPO_ROOT): boolean {
  return under(realish(path), realish(resolve(root, dir)));
}

/** 声を含む出力の置き場所として使ってよいか。だめなら理由を返す */
export function privateOutProblem(path: string, root = REPO_ROOT, allow: string[] = ["data/local"]): string | undefined {
  // リンクやジャンクションで別の場所につながるフォルダにだまされないよう、実際の場所で比べる
  const abs = realish(path);
  root = realish(root);
  const rel = relative(root, abs).replace(/\\/g, "/");
  if (rel === "") return "リポジトリの一番上そのもの";
  if (rel.startsWith("../") || rel === ".." || isAbsolute(rel)) {
    // リポジトリの外：登録した場所の下だけ
    if (registeredDirs(root).some((d) => under(abs, d))) return undefined;
    return `リポジトリの外の ${abs}。組織が声を置いてよいと認めた場所なら、${PRIVATE_DIRS_FILE} に登録してから回す`;
  }
  if (allow.some((a) => rel === a || rel.startsWith(a + "/"))) return undefined;
  return rel;
}

/** 声を含む出力の置き場所を確かめ、だめなら止める（書き始める前に呼ぶ） */
export function assertPrivateOut(path: string, what: string, example: string, allow: string[] = ["data/local"]): void {
  const p = privateOutProblem(path, REPO_ROOT, allow);
  if (p === undefined) return;
  throw new Error(`${what}（${p}）には、声から作ったものが入ります。リポジトリの中なら ${allow.map((a) => a + "/").join(" か ")} の下にしてください（Git から外れる場所）。例：${example}`);
}
