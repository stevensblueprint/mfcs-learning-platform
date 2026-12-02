# MFCS

Next.js application built with React, TypeScript, and Tailwind CSS.

## Local development

1. Install the dependencies in the lockfile:

   ```sh
   npm ci
   ```

2. Create `.env.local` from `.env.example` if it does not already exist.

3. Start PostgreSQL:

   ```sh
   npm run db:up
   ```

4. Apply committed migrations:

   ```sh
   npm run db:migrate
   ```

5. Start the development server:

   ```sh
   npm run dev
   ```

6. Provision a local account using the instructions below, then open http://localhost:3000.

## Database Changes

1. Create a migration:

   ```sh
   npm run db:migration:create -- describe-the-change
   ```

2. Write the SQL in the generated migration, then apply it:

   ```sh
   npm run db:migrate
   ```

3. Stop PostgreSQL:

   ```sh
   npm run db:down
   ```

## Checks

Run each command individually and resolve any failures:

```sh
npm run typecheck
npm run lint
npm run build
```

## Production build

```sh
npm run build
npm start
```

## Lesson workspace

Teachers manage their own lessons and assign them to their own classes. Admins can
manage any lesson and assign it to any class. Students see published lessons
assigned to their class. Staff can preview an unsaved edit without recording
progress. Duplicating a lesson copies its vocabulary and questions into a fresh
draft owned by the person who copied it. Assign classes before publishing the copy.

Lesson authoring uses the normalized PostgreSQL tables described in
[the database schema](docs/database.md). The browser-local prototype records remain
in `mfcs.database.v2` on the browsers where they were created. Existing prototype
records can be imported as drafts from the lesson library. Retrying an import
returns the draft already created for that account. If another editor changes
a lesson before you save, your edits stay open so you can copy them before reloading.

### Provision an account

Until a school identity provider is connected, sign-in accepts provisioned
accounts. Add a row to `users` with the appropriate role. Give students a
`student_class_id` to see assigned lessons. For example, the following SQL creates
a teacher and one class on an empty database.

```sql
WITH teacher AS (
  INSERT INTO users (auth_provider_id, display_name, username, email, role)
  VALUES ('manual:teacher', 'Demo Teacher', 'teacher', 'teacher@mfcs.test', 'TEACHER')
  RETURNING id
)
INSERT INTO classes (name, teacher_id) SELECT 'Beginner A', id FROM teacher;
```

Generate a session secret with `openssl rand -hex 32`. Generate a password hash
for each provisioned username. In Bash or Zsh, the following prompts for the
password without displaying it.

```sh
read -rs mfcs_password
printf '%s' "$mfcs_password" | node -e 'const {randomBytes,scryptSync}=require("node:crypto");const salt=randomBytes(16).toString("hex");const password=require("node:fs").readFileSync(0);console.log(salt+":"+scryptSync(password,salt,32).toString("hex"))'
unset mfcs_password
```

Set `MFCS_SESSION_SECRET` to the generated secret and
`MFCS_ACCOUNT_PASSWORD_HASHES` to a JSON object keyed by username, such as
`{"teacher":"salt:hash"}`, using the generated values. For local development, put
these in `.env.local`. Password recovery still uses the existing demo screen.

## Deploy to Railway

1. Add a [PostgreSQL service](https://docs.railway.com/databases/postgresql) and a
   GitHub service for this repository in the same Railway environment.
2. Set the app's `DATABASE_URL` to `${{Postgres.DATABASE_URL}}`. Use the actual
   database service name in the reference. Add the account and session variables
   described above to the app service.
3. Configure `npm run build` as the build command, `npm run db:migrate:deploy` as
   the [pre-deploy command](https://docs.railway.com/deployments/pre-deploy-command),
   and `npm start` as the start command. Set the healthcheck path to
   `/api/health/db` and generate an HTTPS domain for browser access.
4. Provision account and class rows after the migrations complete. Use the
   generated HTTPS URL to sign in and verify that a teacher can publish to a
   class and a student in that class can open the lesson.

Run the authoring validation tests with Node 22+ using `npm test`.
