// Edge function: notify-tutor
// Sends the tutor an alert when a student hands in homework.
// Telegram (preferred): secret TELEGRAM_BOT_TOKEN from @BotFather. The tutor sends /start to the bot once;
//   the chat id is then found automatically and remembered in public.app_settings.
// WhatsApp (fallback, CallMeBot): secrets CALLMEBOT_PHONE + CALLMEBOT_APIKEY.
import { createClient } from "npm:@supabase/supabase-js@2";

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
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const SITE = Deno.env.get("SITE_URL") ?? "https://mayukahp494.github.io/maths-class/";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const admin = createClient(url, envKey("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS"), { auth: { persistSession: false } });
    // who is calling?
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: u } = await admin.auth.getUser(token);
    if (!u?.user) return json({ error: "Not signed in" }, 401);
    const { submission_id, test } = await req.json();

    const phone = Deno.env.get("CALLMEBOT_PHONE") ?? "", apikey = Deno.env.get("CALLMEBOT_APIKEY") ?? "";
    let text: string;
    if (test) {
      const { data: me } = await admin.from("profiles").select("role").eq("id", u.user.id).single();
      if (me?.role !== "tutor") return json({ error: "Only the tutor can send a test" }, 403);
      text = "✅ Test from your class website — homework hand-in alerts are working.";
    } else {
      const { data: sub, error: subErr } = await admin.from("submissions").select("id, submitted_at, file_paths, homework_id, student_id").eq("id", submission_id).single();
      if (!sub) return json({ error: "Submission not found" + (subErr ? ": " + subErr.message : "") }, 404);
      const { data: st } = await admin.from("students").select("full_name, user_id, class_id, is_test").eq("id", sub.student_id).single();
      if (!st || st.user_id !== u.user.id) return json({ error: "Not your submission" }, 403);
      if (Date.now() - new Date(sub.submitted_at ?? Date.now()).getTime() > 15 * 60 * 1000) return json({ skipped: "old submission" });
      const [{ data: hw }, { data: cls }] = await Promise.all([
        admin.from("homeworks").select("title").eq("id", sub.homework_id).single(),
        admin.from("classes").select("name").eq("id", st.class_id).single(),
      ]);
      const when = new Date(sub.submitted_at ?? Date.now()).toLocaleString("en-GB", { timeZone: "Asia/Colombo", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
      const n = (sub.file_paths ?? []).length;
      text = `📥 ${st.is_test ? "[TEST] " : ""}${st.full_name} (${cls?.name ?? "class"}) handed in "${hw?.title ?? "homework"}" — ${n} file${n === 1 ? "" : "s"}, ${when}.\nReview: ${SITE}#marking`;
    }
    const tg = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
    if (tg) {
      let chat = Deno.env.get("TELEGRAM_CHAT_ID") ?? "";
      if (!chat) { const { data: row } = await admin.from("app_settings").select("value").eq("key", "telegram_chat_id").maybeSingle(); chat = row?.value ?? ""; }
      if (!chat) {
        const up = await (await fetch(`https://api.telegram.org/bot${tg}/getUpdates`)).json();
        const msgs = (up?.result ?? []).map((x: any) => x.message).filter((m: any) => m?.chat?.type === "private");
        const m = msgs.reverse().find((m: any) => /^\/start/.test(m.text ?? "")) ?? msgs[0];
        if (!m) return json({ skipped: "Open your Telegram bot and press Start (or send /start), then try again." });
        chat = String(m.chat.id);
        await admin.from("app_settings").upsert({ key: "telegram_chat_id", value: chat });
      }
      const r = await fetch(`https://api.telegram.org/bot${tg}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }) });
      const j = await r.json().catch(() => ({}));
      return json({ sent: !!j.ok, via: "telegram", info: j.ok ? "" : (j.description ?? `status ${r.status}`) });
    }
    if (!phone || !apikey) return json({ skipped: "Alerts not set up yet — add the TELEGRAM_BOT_TOKEN secret in Supabase." });
    const r = await fetch(`https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(phone)}&text=${encodeURIComponent(text)}&apikey=${encodeURIComponent(apikey)}`);
    const body = (await r.text()).slice(0, 300);
    return json({ sent: r.ok, via: "whatsapp", status: r.status, info: body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160) });
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
