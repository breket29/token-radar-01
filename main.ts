// Token Radar's entrypoint (Node 22, standard library only).
//
// Reads the sealed snapshot from /input/snapshot.json (or --input <file|dir>),
// scores every pre-token protocol with the radar-5 model in lib/model.ts,
// writes the ranked board to /output/board.json, writes the dashboard's data
// beside it as data.js, copies this repository's dashboard/ and screenshots/
// to /output, and writes /output/dossier.json with the vendored make.fun
// library. The dossier is written last: the scorer rebuilds it from the same
// /output and compares bytes, so nothing may change after it.
//
// After writing, the entrypoint re-reads the board it wrote, re-runs the
// gate check on the parsed rows, and confirms the dossier fits its 1.5 MiB
// cap, so a bad write fails loudly here instead of at the scorer.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's own caps: the text cap shapes the bytes, the rest refuse. */
const TEXT_MAX_BYTES = 65_536;
const DOSSIER_MAX_BYTES = 1_572_864;
const SCREENSHOT_MAX = 4;
const SCREENSHOT_MAX_BYTES = 524_288;
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** --name <value> out of the arguments, or the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

/** Copy one directory's regular files into `to`, skipping names that start with a dot. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dashFiles = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
  if (statSync(join(here, 'screenshots', name)).size > SCREENSHOT_MAX_BYTES) {
    process.stderr.write(`token radar: screenshots/${name} is over the ${SCREENSHOT_MAX_BYTES} byte cap\n`);
    process.exit(1);
  }
}
if (shots.length > SCREENSHOT_MAX) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} images: hand in at most ${SCREENSHOT_MAX}\n`);
  process.exit(1);
}

// The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
// A second build from the same /output must produce the same bytes, or the
// dossier is not deterministic and the scorer's comparison would fail.
const dossierCaps = { text_max_bytes: TEXT_MAX_BYTES, screenshots: { max: SCREENSHOT_MAX, max_bytes: SCREENSHOT_MAX_BYTES }, dashboard: { max_files: 400, max_bytes: 4_194_304 } };
const dossierText = buildDossier(out, dossierCaps);
writeFileSync(join(out, 'dossier.json'), dossierText);
const dossierAgain = buildDossier(out, dossierCaps);
if (!Buffer.from(dossierAgain).equals(Buffer.from(dossierText))) {
  process.stderr.write(`token radar: the dossier is not deterministic: two builds from the same /output differ\n`);
  process.exit(1);
}

// Verify what was written: re-read the board from disk and re-run the gate
// on the parsed rows, and confirm the dossier fits its cap.
const writtenBoard = JSON.parse(readFileSync(join(out, 'board.json'), 'utf8')) as { rows: typeof board };
const writtenIssue = boardIssue(writtenBoard.rows, snapshot);
if (writtenIssue !== null) {
  process.stderr.write(`token radar: the board written to ${join(out, 'board.json')} fails the gate on re-read: ${writtenIssue}\n`);
  process.exit(1);
}
const dossierBytes = statSync(join(out, 'dossier.json')).size;
if (dossierBytes > DOSSIER_MAX_BYTES) {
  process.stderr.write(`token radar: ${join(out, 'dossier.json')} is ${dossierBytes} bytes, over the ${DOSSIER_MAX_BYTES} byte cap\n`);
  process.exit(1);
}

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live set aside)\n` +
    `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')} (${dashFiles.length} files), ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n` +
    `token radar: verified on re-read: ${writtenBoard.rows.length} rows, gate clean, dossier ${dossierBytes} bytes\n`,
);
