// Edge function: mark-submission
// Reads a student's uploaded answers (PDF / photos), compares them with the
// tutor's marking scheme using Claude, and saves per-question marks.
import { createClient } from "npm:@supabase/supabase-js@2";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";

// Works with both the newer (publishable/secret) and the legacy (anon/service_role) Supabase keys.
function envKey(legacy: string, modern: string): string {
  const v = Deno.env.get(legacy);
  if (v) return v;
  const m = Deno.env.get(modern);
  if (!m) return "";
  try { const j = JSON.parse(m); return typeof j === "string" ? j : (j.default ?? Object.values(j)[0] ?? ""); } catch { return m; }
}

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const MODEL = Deno.env.get("ANTHROPIC_MODEL") ?? "claude-sonnet-5-5";

function mediaType(path: string) {
  const p = path.toLowerCase();
  if (p.endsWith(".pdf")) return "application/pdf";
  if (p.endsWith(".png")) return "image/png";
  if (p.endsWith(".webp")) return "image/webp";
  if (p.endsWith(".gif")) return "image/gif";
  return "image/jpeg";
}

async function markIt(admin: ReturnType<typeof createClient>, submissionId: string) {
  const { data: sub, error } = await admin.from("submissions").select("*").eq("id", submissionId).single();
  if (error || !sub) throw new Error("Submission not found");

  const { data: hw } = await admin.from("homeworks").select("title, instructions").eq("id", sub.homework_id).single();
  const { data: qs } = await admin.from("homework_questions")
    .select("id, label, topic, max_marks, position, question_text").eq("homework_id", sub.homework_id).order("position");
  const { data: schemes } = await admin.from("question_schemes")
    .select("question_id, final_answer, worked_solution").eq("homework_id", sub.homework_id);
  if (!qs?.length) throw new Error("This homework has no questions set up yet.");

  const schemeBy = new Map((schemes ?? []).map((s) => [s.question_id, s]));
  const questions = qs.map((q) => ({
    question_id: q.id, label: q.label, question: q.question_text ?? "", topic: q.topic, max_marks: Number(q.max_marks),
    final_answer: schemeBy.get(q.id)?.final_answer ?? "",
    marking_scheme: schemeBy.get(q.id)?.worked_solution ?? "",
  }));

  // Student's files → content blocks
  const content: unknown[] = [];
  for (const path of sub.file_paths ?? []) {
    const { data: blob, error: dErr } = await admin.storage.from("submissions").download(path);
    if (dErr || !blob) throw new Error(`Could not read uploaded file ${path}`);
    const b64 = encodeBase64(new Uint8Array(await blob.arrayBuffer()));
    const mt = mediaType(path);
    content.push(mt === "application/pdf"
      ? { type: "document", source: { type: "base64", media_type: mt, data: b64 } }
      : { type: "image", source: { type: "base64", media_type: mt, data: b64 } });
  }
  if (!content.length) throw new Error("No files were uploaded.");

  content.push({
    type: "text",
    text:
`Homework: ${hw?.title ?? ""}
${hw?.instructions ? "Instructions: " + hw.instructions : ""}

Above are the pages of the student's handwritten answers. Mark every question below against the tutor's marking scheme.

QUESTIONS AND MARKING SCHEME (JSON):
${JSON.stringify(questions, null, 2)}

Rules:
- Find each question's answer in the pages by its label. If you cannot find it, use "not_attempted" with 0 marks.
- Accept equivalent forms of the answer (e.g. 0.5 = 1/2, 3a + 4b = 4b + 3a, units written differently).
- If the marking scheme only gives a final answer, give full marks for a correct answer; for 2-mark questions give 1 mark for clearly correct method with a slip.
- Follow the marking scheme: give method marks for correct working even if the final answer is wrong, as a fair maths teacher would.
- marks_awarded must be between 0 and max_marks, in steps of 0.5.
- result: "correct" = full marks, "partial" = some marks, "incorrect" = 0 marks but attempted, "not_attempted".
- comment: one short, kind sentence to the student saying what was right or exactly where it went wrong.
- If handwriting is unreadable, say so in the comment and mark what you can.
- overall_feedback: 2–3 encouraging sentences to the student.
- improvement_points: 2–4 short, specific things to practise (e.g. "Check signs when expanding brackets with a negative").

Reply with ONLY this JSON, no other text:
{"questions":[{"question_id":"...","marks_awarded":0,"result":"correct|partial|incorrect|not_attempted","comment":"..."}],
 "overall_feedback":"...","improvement_points":["..."]}`,
  });

  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw new Error("ANTHROPIC_API_KEY is not set on the server.");
  const resp = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 4000,
      system: "You are an experienced, fair and encouraging secondary-school maths teacher marking homework. You always reply with valid JSON only.",
      messages: [{ role: "user", content }],
    }),
  });
  if (!resp.ok) throw new Error(`AI marking failed (${resp.status}): ${(await resp.text()).slice(0, 300)}`);
  const out = await resp.json();
  const text: string = (out.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end < 0) throw new Error("AI reply was not JSON");
  const parsed = JSON.parse(text.slice(start, end + 1));

  const maxBy = new Map(questions.map((q) => [q.question_id, q.max_marks]));
  const allowed = ["correct", "partial", "incorrect", "not_attempted"];
  const got = new Map<string, { marks_awarded: number; result: string; comment: string }>();
  for (const r of parsed.questions ?? []) {
    if (!maxBy.has(r.question_id)) continue;
    const max = maxBy.get(r.question_id)!;
    let m = Math.round(Number(r.marks_awarded || 0) * 2) / 2;
    m = Math.min(Math.max(m, 0), max);
    let res = allowed.includes(r.result) ? r.result : (m >= max ? "correct" : m > 0 ? "partial" : "incorrect");
    if (m >= max) res = "correct"; else if (m > 0 && res === "correct") res = "partial";
    got.set(r.question_id, { marks_awarded: m, result: res, comment: String(r.comment ?? "").slice(0, 500) });
  }
  const rows = questions.map((q) => ({
    submission_id: submissionId, question_id: q.question_id,
    ...(got.get(q.question_id) ?? { marks_awarded: 0, result: "not_attempted", comment: "No answer found for this question." }),
  }));
  const { error: rErr } = await admin.from("question_results").upsert(rows);
  if (rErr) throw new Error(rErr.message);

  const total = rows.reduce((a, r) => a + r.marks_awarded, 0);
  const totalMax = questions.reduce((a, q) => a + q.max_marks, 0);
  await admin.from("submissions").update({
    status: "marked", total_score: total, total_max: totalMax, marked_at: new Date().toISOString(),
    overall_feedback: String(parsed.overall_feedback ?? "").slice(0, 1500),
    improvement_points: (parsed.improvement_points ?? []).slice(0, 6).map((x: unknown) => String(x).slice(0, 200)),
    error_message: null,
  }).eq("id", submissionId);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const userClient = createClient(url, envKey("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS"), {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ error: "Please sign in again." }, 401);

    const admin = createClient(url, envKey("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS"), { auth: { persistSession: false } });
    const { submission_id } = await req.json();
    const { data: sub } = await admin.from("submissions").select("id, status, student_id").eq("id", submission_id).single();
    if (!sub) return json({ error: "Submission not found" }, 404);

    // Who may start marking: the tutor, the student, or the student's parent.
    const { data: prof } = await admin.from("profiles").select("role").eq("id", user.id).single();
    const isTutor = prof?.role === "tutor";
    if (!isTutor) {
      const { data: st } = await admin.from("students").select("user_id").eq("id", sub.student_id).single();
      const { data: link } = await admin.from("parent_students").select("parent_id")
        .eq("parent_id", user.id).eq("student_id", sub.student_id).maybeSingle();
      if (st?.user_id !== user.id && !link) return json({ error: "Not allowed" }, 403);
      // students/parents can only start the first marking, not re-mark
      if (!["submitted", "error"].includes(sub.status)) return json({ error: "Already marked" }, 409);
    }

    await admin.from("submissions").update({ status: "marking", error_message: null }).eq("id", submission_id);

    const job = markIt(admin, submission_id).catch(async (e) => {
      await admin.from("submissions").update({ status: "error", error_message: String(e.message ?? e).slice(0, 500) })
        .eq("id", submission_id);
    });
    // Run in the background so the page doesn't wait; it checks back for the result.
    // deno-lint-ignore no-explicit-any
    const rt = (globalThis as any).EdgeRuntime;
    if (rt?.waitUntil) { rt.waitUntil(job); return json({ ok: true, queued: true }); }
    await job;
    return json({ ok: true });
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
