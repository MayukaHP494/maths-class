# Class Portal — how to put it online

The site is one file (`index.html`) plus a free Supabase database.
Until you add your Supabase keys, it runs in **demo mode** with sample data.

Demo logins: `tutor / tutor123` · `student8` / `student9` / `parent` (password `demo123`; the parent login sees both children)

Already loaded: your two IXL classes (Grade 08 UK and Grade 09 UK), all 6 units with every subtopic, and the full homework bank from your tutes: 96 Year 8 sheets and 84 Year 9 sheets, every question with its answer.

---

## What you need (all free to start)
| Service | Used for | Cost |
|---|---|---|
| **Supabase** (supabase.com) | Logins, database, file storage, server functions | Free tier: 500 MB database, 1 GB files |
| **Anthropic API** (console.anthropic.com) | Reading handwritten answers and marking them | Pay as you go, roughly a few US cents per homework |
| **GitHub Pages** | Hosting the website | Free (same way as your portfolio) |

---

## Step 1: Create the database
1. Go to supabase.com and create a **New project**. Choose a region close to your students.
2. Open **SQL Editor → New query**, paste everything in `supabase/schema.sql` and click **Run**.
3. Open **Authentication → Sign In / Providers**:
   - Keep **Email** turned on.
   - Turn **OFF** "Allow new users to sign up", so only you can create accounts.
   - Turn **OFF** "Confirm email".

## Step 2: Make your tutor account
1. Open **Authentication → Users → Add user → Create new user**. Use your real email and a strong password, and tick "Auto confirm".
2. Copy the new user's **UID**. Then go to the SQL Editor and run this, with your UID pasted in:
   ```sql
   insert into profiles (id, role, full_name, username)
   values ('PASTE-YOUR-UID-HERE', 'tutor', 'Mayuka', 'mayuka');
   ```
   You sign in with your **email**. Students and parents sign in with the **username** you give them.
3. Load your classes and homework bank: in the SQL Editor, open `supabase/seed-grade08.sql`, paste it in, and click **Run**. Then do the same with `supabase/seed-grade09.sql`.
   These create both classes, every lesson, and all 180 homework sheets with answers. The homework starts **unassigned**.

## Step 3: Deploy the two server functions
Install the Supabase CLI (https://supabase.com/docs/guides/cli), then run these from inside the `class-portal` folder:
```bash
supabase login
supabase link --project-ref YOUR_PROJECT_REF        # shown in Project Settings → General
supabase secrets set ANTHROPIC_API_KEY=sk-ant-...     # from console.anthropic.com
supabase secrets set LOGIN_EMAIL_DOMAIN=classportal.local
supabase functions deploy admin-users --no-verify-jwt
supabase functions deploy mark-submission --no-verify-jwt
```
`--no-verify-jwt` is safe here because both functions check the user's login themselves.
To choose a different Claude model, add `supabase secrets set ANTHROPIC_MODEL=...`. The default is `claude-sonnet-5-5`.

## Step 4: Connect the website
Open `index.html` and fill in the settings block near the top:
```js
SUPABASE_URL: "https://xxxx.supabase.co",        // Project Settings → API
SUPABASE_ANON_KEY: "eyJ...",                      // the "anon" / publishable key (safe to publish)
```
**Never** put the `service_role` / secret key in `index.html`.

## Step 5: Publish
1. Create a new GitHub repository, for example `maths-class`, and upload `index.html` and `syllabus-data.js`.
2. Open **Settings → Pages → Deploy from branch → main**.
3. Your site will be at `https://mayukahp494.github.io/maths-class/`.

## Step 6: Set up your classes
Sign in as tutor, then:
1. **Students & parents** → add your Grade 8 and Grade 9 students to their classes (each one gets a username and password) → add **one** parent login and tick **both** children, so the parent sees both of them with one username and password.
2. **Syllabus & sessions** → set the next session date and plan. Lessons you've taught are ticked off automatically when you assign their homework, and you can change any lesson's status here.
3. **Homework** → choose the class → open a unit → press **Assign** on a topic after you've taught it. The student then sees the questions, does them on paper and uploads photos or a PDF.
4. Questions are worth 1 mark each, or 2 marks for "explain" questions. Use **Edit** to change marks or add worked solutions.

---

## How marking works
1. The student (or parent) uploads a PDF or photos of the paper.
2. The `mark-submission` function sends the pages and your marking scheme to Claude. Claude gives marks per question, method marks included, and writes a comment.
3. The student sees their marks, feedback and the **full marking scheme**. Answers stay hidden until the work is marked.
4. You check it under **Marking**: change any marks and press **Save & mark as checked**. The badge then changes to "Checked by teacher".
5. If the AI fails (for example, an unreadable photo), the submission shows under "Needs manual marking" and you can enter the marks yourself.

Tip: put method marks in the worked solution (e.g. "M1 for 3x = 15, A1 for x = 5") so the AI awards partial credit the way you would.

---

## Current setup (Dec 2026)
- **AI marking is switched off** (`AI_MARKING: false` in index.html). Hand-ins go to **Marking → Waiting for you to mark**. Students see every answer as soon as they hand in.
- **Question papers:** go to Homework → **Upload question papers** and select the PDFs named `G8-001 ….pdf` / `G9-001 ….pdf`. Each one is filed under its homework automatically.
- To turn AI marking on later: add the `ANTHROPIC_API_KEY` secret in Supabase, then set `AI_MARKING: true`.
