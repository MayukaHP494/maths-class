// Edge function: admin-users
// Lets the tutor create / manage student and parent logins.
// Only a signed-in user whose profile role is 'tutor' can call it.
import { createClient } from "npm:@supabase/supabase-js@2";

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

const DOMAIN = Deno.env.get("LOGIN_EMAIL_DOMAIN") ?? "classportal.local";
const toEmail = (username: string) => `${username.trim().toLowerCase()}@${DOMAIN}`;
const validUsername = (u: string) => /^[a-z0-9._-]{3,30}$/i.test(u ?? "");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = envKey("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS");
    const service = envKey("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS");

    const userClient = createClient(url, anon, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ error: "Please sign in again." }, 401);

    const admin = createClient(url, service, { auth: { persistSession: false } });
    const { data: me } = await admin.from("profiles").select("role").eq("id", user.id).single();
    if (me?.role !== "tutor") return json({ error: "Only the tutor can do this." }, 403);

    const body = await req.json();

    const createLogin = async (username: string, password: string, full_name: string, role: string) => {
      if (!validUsername(username)) throw new Error("Username must be 3–30 letters, numbers, dots, dashes or underscores.");
      if (!password || password.length < 6) throw new Error("Password must be at least 6 characters.");
      const { data, error } = await admin.auth.admin.createUser({
        email: toEmail(username), password, email_confirm: true, user_metadata: { full_name, role },
      });
      if (error) throw new Error(error.message.includes("already") ? "That username is already taken." : error.message);
      const uid = data.user!.id;
      const { error: pErr } = await admin.from("profiles")
        .insert({ id: uid, role, full_name, username: username.trim().toLowerCase() });
      if (pErr) { await admin.auth.admin.deleteUser(uid); throw new Error(pErr.message); }
      return uid;
    };

    switch (body.action) {
      case "create_student": {
        const uid = await createLogin(body.username, body.password, body.full_name, "student");
        const { data, error } = await admin.from("students")
          .insert({ full_name: body.full_name, class_id: body.class_id || null, user_id: uid })
          .select().single();
        if (error) { await admin.auth.admin.deleteUser(uid); throw new Error(error.message); }
        return json({ student: data });
      }
      case "create_parent": {
        const uid = await createLogin(body.username, body.password, body.full_name, "parent");
        const ids: string[] = body.student_ids ?? [];
        if (ids.length) {
          await admin.from("parent_students").insert(ids.map((sid) => ({ parent_id: uid, student_id: sid })));
        }
        return json({ parent_id: uid });
      }
      case "set_parent_children": {
        await admin.from("parent_students").delete().eq("parent_id", body.parent_id);
        const ids: string[] = body.student_ids ?? [];
        if (ids.length) {
          const { error } = await admin.from("parent_students")
            .insert(ids.map((sid) => ({ parent_id: body.parent_id, student_id: sid })));
          if (error) throw new Error(error.message);
        }
        return json({ ok: true });
      }
      case "reset_password": {
        if (!body.password || body.password.length < 6) throw new Error("Password must be at least 6 characters.");
        const { error } = await admin.auth.admin.updateUserById(body.user_id, { password: body.password });
        if (error) throw new Error(error.message);
        return json({ ok: true });
      }
      case "delete_student": {
        const { data: s } = await admin.from("students").select("user_id").eq("id", body.student_id).single();
        // remove uploaded answer files for this student
        const { data: subs } = await admin.from("submissions").select("file_paths").eq("student_id", body.student_id);
        const paths = (subs ?? []).flatMap((x) => x.file_paths ?? []);
        if (paths.length) await admin.storage.from("submissions").remove(paths);
        await admin.from("students").delete().eq("id", body.student_id);
        if (s?.user_id) await admin.auth.admin.deleteUser(s.user_id);
        return json({ ok: true });
      }
      case "delete_parent": {
        await admin.auth.admin.deleteUser(body.user_id); // cascades profile + links
        return json({ ok: true });
      }
      default:
        return json({ error: "Unknown action" }, 400);
    }
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
