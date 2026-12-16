// Edge function: self-signup
// Lets a new student or parent create their own login — but only with a code from the tutor:
//   student → the class join code (puts them in that class)
//   parent  → one or more student parent codes (links them to those children)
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
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const DOMAIN = Deno.env.get("LOGIN_EMAIL_DOMAIN") ?? "classportal.local";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, envKey("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS"), { auth: { persistSession: false } });
    const b = await req.json();
    const role = b.role === "parent" ? "parent" : "student";
    const full_name = String(b.full_name ?? "").trim().slice(0, 80);
    const username = String(b.username ?? "").trim().toLowerCase();
    const password = String(b.password ?? "");
    const codes = String(b.code ?? "").toUpperCase().split(/[\s,;]+/).map((c) => c.trim()).filter(Boolean).slice(0, 6);

    if (full_name.length < 2) return json({ error: "Please enter your full name." }, 400);
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) return json({ error: "Username must be 3–30 letters, numbers, dots, dashes or underscores." }, 400);
    if (password.length < 6) return json({ error: "Password must be at least 6 characters." }, 400);
    if (!codes.length) return json({ error: "Please enter the code from your tutor." }, 400);

    let classId: string | null = null, studentIds: string[] = [];
    if (role === "student") {
      const { data: cls } = await admin.from("classes").select("id").eq("join_code", codes[0]).maybeSingle();
      if (!cls) return json({ error: "That class code isn't right. Please check it with your tutor." }, 400);
      classId = cls.id;
    } else {
      const { data: sts } = await admin.from("students").select("id, parent_code").in("parent_code", codes);
      if (!sts?.length || sts.length !== new Set(codes).size) return json({ error: "One of those parent codes isn't right. Please check it with your tutor." }, 400);
      studentIds = sts.map((s) => s.id);
    }

    const { data, error } = await admin.auth.admin.createUser({
      email: `${username}@${DOMAIN}`, password, email_confirm: true, user_metadata: { full_name, role },
    });
    if (error) return json({ error: error.message.includes("already") ? "That username is already taken — please choose another." : error.message }, 400);
    const uid = data.user!.id;
    const { error: pErr } = await admin.from("profiles").insert({ id: uid, role, full_name, username });
    if (pErr) { await admin.auth.admin.deleteUser(uid); return json({ error: pErr.message }, 400); }

    if (role === "student") {
      const { error: sErr } = await admin.from("students").insert({ full_name, class_id: classId, user_id: uid });
      if (sErr) { await admin.auth.admin.deleteUser(uid); return json({ error: sErr.message }, 400); }
    } else {
      const { error: lErr } = await admin.from("parent_students").insert(studentIds.map((sid) => ({ parent_id: uid, student_id: sid })));
      if (lErr) { await admin.auth.admin.deleteUser(uid); return json({ error: lErr.message }, 400); }
    }
    return json({ ok: true });
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
