// Builds worker/src/course.json from course/lessons/*.md.
//
//   node worker/scripts/build-course.mjs          # build
//   node worker/scripts/build-course.mjs --verify # also run every example with `go run` and check its output
//
// Lesson file format (one directive per line, content follows until the next directive):
//   @lesson 5 | Slices I: how slices really work
//   @goal  What you'll be able to do after this lesson
//   @card  Card title            (theory card; mini-markdown body)
//   @example Title               (body: a ```go fenced program)
//   @output                      (exact stdout of the example; verified with --verify)
//   @explain                     (optional explanation shown under the output)
//   @quiz                        (question; optional ```go code; options: "- wrong" / "+ right")
//   @why                         (quiz explanation, <=200 chars)
//   @iq m1-3 m1-4                (reuse bank questions by id)
//   @iq                          (new interview question; then @a answer)
//   @a
//   @practice Title              (task; then @hint, @solution)
//   @hint
//   @solution
//   @cheat                       (one-screen cheat sheet)

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const lessonsDir = path.join(root, "course/lessons");
const bank = JSON.parse(fs.readFileSync(path.join(root, "worker/src/bank.json"), "utf8"));
const bankIds = new Set(bank.questions.map((q) => q.id));

// ---------- mini-markdown → Telegram HTML ----------
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function md(src) {
  const parts = src.split("```");
  let out = "";
  parts.forEach((p, i) => {
    if (i % 2 === 1) {
      let lang = "";
      const nl = p.indexOf("\n");
      if (nl >= 0) {
        const first = p.slice(0, nl).trim();
        if (first && !/[ (){}=:;]/.test(first)) { lang = first; p = p.slice(nl + 1); }
      }
      const code = esc(p.replace(/^\n+|\n+$/g, ""));
      out += lang ? `<pre><code class="language-${lang}">${code}</code></pre>` : `<pre>${code}</pre>`;
      return;
    }
    out += esc(p)
      .replace(/`([^`\n]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
  });
  return out;
}
const plain = (s) => s.replace(/`/g, "").replace(/\*\*/g, "").trim();

// ---------- parser ----------
function parseLesson(file) {
  const src = fs.readFileSync(file, "utf8");
  const L = { cards: [], examples: [], quizzes: [], iqs: [], practice: null, cheat: "" };
  let cur = null; // { set(text) }
  let buf = [];
  const flush = () => { if (cur) cur(buf.join("\n").replace(/^\n+|\s+$/g, "")); buf = []; };
  const err = (m) => { throw new Error(`${path.basename(file)}: ${m}`); };

  for (const line of src.split("\n")) {
    const m = /^@(lesson|goal|card|example|output|explain|quiz|why|iq|a|practice|hint|solution|cheat)\b ?(.*)$/.exec(line);
    if (!m) { buf.push(line); continue; }
    flush();
    const [, d, arg] = m;
    switch (d) {
      case "lesson": {
        const [n, title] = arg.split("|").map((s) => s.trim());
        L.n = Number(n); L.title = title; cur = null; break;
      }
      case "goal": L.goal = arg; cur = (t) => { if (t) L.goal += " " + t; }; break;
      case "card": { const c = { title: arg }; L.cards.push(c); cur = (t) => (c.body = t); break; }
      case "example": { const e = { title: arg }; L.examples.push(e); cur = (t) => (e.code = t); break; }
      case "output": { const e = L.examples.at(-1) || err("@output without @example"); e.nondet = /nondeterministic/.test(arg); cur = (t) => (e.output = t); break; }
      case "explain": { const e = L.examples.at(-1) || err("@explain without @example"); cur = (t) => (e.explain = t); break; }
      case "quiz": { const q = {}; L.quizzes.push(q); cur = (t) => (q.raw = t); break; }
      case "why": { const q = L.quizzes.at(-1) || err("@why without @quiz"); cur = (t) => (q.why = (arg + " " + t).trim()); break; }
      case "iq":
        if (arg.trim()) {
          for (const id of arg.trim().split(/\s+/)) {
            if (!bankIds.has(id)) err(`unknown bank question ${id}`);
            L.iqs.push({ ref: id });
          }
          cur = null;
        } else { const q = {}; L.iqs.push(q); cur = (t) => (q.q = t); }
        break;
      case "a": { const q = L.iqs.at(-1); if (!q || q.ref) err("@a must follow a new @iq"); cur = (t) => (q.a = t); break; }
      case "practice": L.practice = { title: arg }; cur = (t) => (L.practice.task = t); break;
      case "hint": cur = (t) => (L.practice.hint = t); break;
      case "solution": cur = (t) => (L.practice.solution = t); break;
      case "cheat": cur = (t) => (L.cheat = t); break;
    }
  }
  flush();
  if (!L.n || !L.title) err("missing @lesson");
  if (!L.cards.length) err("needs at least one @card");

  // quizzes: split question/code/options
  for (const [i, q] of L.quizzes.entries()) {
    const lines = q.raw.split("\n");
    const opts = [];
    let correct = -1;
    const qtext = [];
    let inCode = false;
    for (const ln of lines) {
      if (ln.startsWith("```")) inCode = !inCode;
      if (!inCode && /^[-+] /.test(ln)) {
        if (ln[0] === "+") correct = opts.length;
        opts.push(plain(ln.slice(2)));
      } else qtext.push(ln);
    }
    const text = qtext.join("\n").trim();
    const codeMatch = /```[\s\S]*?```/.exec(text);
    q.code = codeMatch ? md(codeMatch[0]) : "";
    q.question = plain(text.replace(/```[\s\S]*?```/, "")).replace(/\s+/g, " ");
    q.options = opts; q.correct = correct;
    q.why = plain(q.why || "");
    delete q.raw;
    const where = `quiz ${i + 1}`;
    if (opts.length < 2 || opts.length > 6) err(`${where}: needs 2-6 options`);
    if (correct < 0) err(`${where}: mark the right option with "+ "`);
    if (q.question.length > 300) err(`${where}: question is ${q.question.length} chars (max 300)`);
    for (const o of opts) if (o.length > 100) err(`${where}: option too long: ${o}`);
    if (q.why.length > 200) err(`${where}: @why is ${q.why.length} chars (max 200)`);
  }
  for (const e of L.examples) if (!e.code || e.output === undefined) err(`example "${e.title}" needs code and @output`);
  for (const q of L.iqs) if (!q.ref && (!q.q || !q.a)) err("new @iq needs question and @a");
  return L;
}

// ---------- render ----------
function render(L) {
  return {
    n: L.n,
    title: L.title,
    goal: md(L.goal || ""),
    cards: L.cards.map((c) => ({ title: c.title, html: md(c.body || "") })),
    examples: L.examples.map((e) => ({
      title: e.title,
      html: md(e.code) + `\n<b>Output</b>${e.nondet ? " <i>(typical run: can vary)</i>" : ""}\n<pre>` + esc(e.output || "(no output)") + "</pre>" + (e.explain ? "\n" + md(e.explain) : ""),
    })),
    quizzes: L.quizzes,
    iqs: L.iqs.map((q) => (q.ref ? { ref: q.ref } : { q: md(q.q), a: md(q.a) })),
    practice: L.practice && {
      title: L.practice.title, task: md(L.practice.task || ""),
      hint: md(L.practice.hint || ""), solution: md(L.practice.solution || ""),
    },
    cheat: md(L.cheat || ""),
  };
}

// ---------- verify examples by running them ----------
function verify(L) {
  const goCode = (s) => (/```go\n([\s\S]*?)```/.exec(s) || [])[1];
  const run = (code, label, expect) => {
    if (!code || !/^package main/m.test(code)) return; // fragments are fine
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lesson-"));
    fs.writeFileSync(path.join(dir, "main.go"), code);
    fs.writeFileSync(path.join(dir, "go.mod"), "module ex\n\ngo 1.24\n");
    let out;
    const race = L.n >= 19 && L.n <= 34; // concurrency lessons also run under the race detector
    try {
      out = execFileSync("go", race ? ["run", "-race", "."] : ["run", "."], { cwd: dir, encoding: "utf8", timeout: 120000, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      if (expect === undefined) throw new Error(`lesson ${L.n} ${label}: does not run:\n${e.stderr}`);
      out = (e.stdout || "") + (e.stderr || ""); // examples may demonstrate panics/deadlocks
    }
    if (/WARNING: DATA RACE/.test(out)) throw new Error(`lesson ${L.n} ${label}: DATA RACE detected\n${out.slice(0, 2000)}`);
    if (expect !== undefined) {
      const norm = (s) => s.replace(/goroutine \d+ \[[^\]]+\]:[\s\S]*/, "").split("\n").map((l) => l.trimEnd()).join("\n").trim();
      if (!norm(out).startsWith(norm(expect)) && norm(out) !== norm(expect)) {
        throw new Error(`lesson ${L.n} ${label}: output mismatch\n--- expected\n${expect}\n--- got\n${out}`);
      }
    }
  };
  L.examples.forEach((e, i) => run(goCode(e.code), `example ${i + 1} "${e.title}"`, e.nondet ? undefined : e.output));
  if (L.practice?.solution) run(goCode(L.practice.solution), "practice solution", undefined);
}

// ---------- main ----------
const files = fs.existsSync(lessonsDir) ? fs.readdirSync(lessonsDir).filter((f) => f.endsWith(".md")).sort() : [];
const lessons = files.map((f) => parseLesson(path.join(lessonsDir, f))).sort((a, b) => a.n - b.n);
if (process.argv.includes("--verify")) {
  for (const L of lessons) { verify(L); process.stdout.write(`✓ lesson ${L.n} verified\n`); }
}
const seen = new Set();
for (const L of lessons) { if (seen.has(L.n)) throw new Error(`duplicate lesson ${L.n}`); seen.add(L.n); }
const out = { lessons: lessons.map(render) };
fs.writeFileSync(path.join(root, "worker/src/course.json"), JSON.stringify(out));
console.log(`built ${lessons.length} lessons → worker/src/course.json`);

// Bundle the study website (worker/web/app.html) as a JS module for the Worker.
const appHtml = fs.readFileSync(path.join(root, "worker/web/app.html"), "utf8");
fs.writeFileSync(path.join(root, "worker/src/app-html.js"),
  "// Generated by worker/scripts/build-course.mjs from worker/web/app.html. Do not edit.\nexport default " + JSON.stringify(appHtml) + ";\n");
console.log("bundled web/app.html → worker/src/app-html.js");
