# ClearView Routes

Internal route management for ClearView Lawns (Windsor, Ontario): daily mowing routes, a mobile screen for crews to navigate, start and finish jobs, service history, and rain-day rescheduling.

**Stack:** React + TypeScript (Vite), Firebase Authentication (Google sign-in), Cloud Firestore with security rules, Firebase Hosting. Runs on Firebase's free Spark plan.

## How access works

Only Google accounts listed in the Firestore `users` collection can use the app. Each entry's document ID is the lowercased email:

```json
{ "email": "name@gmail.com", "name": "Liam", "role": "admin", "crew": "crew1", "active": true }
```

`role` is `admin` or `employee`. Set `active` to `false` to cut off access. The first admin entry is added by hand in the Firebase console (Firestore > Start collection `users`); after that the admin dashboard manages users.

The rules in `firestore.rules` enforce the permissions on Google's side:

- Customers and the user list are admin-only.
- Employees see only their crew's routes and jobs.
- Employees can start, finish, skip or postpone a job and add notes. Start and finish times must be Google's server time.
- Finished jobs are locked for employees, and jobs can't be deleted except by the admin.
- Job IDs are `{date}_{customerId}`, so a customer can't be booked twice on the same day. Side jobs get a `_side{n}` suffix.

## Develop

```bash
npm install
npm run dev
npm run test:rules           # security rules tests (needs Java 25)
```

## Deploy

Pushing to `main` runs lint, build and the rules tests, then deploys hosting and rules to the `clearview-routes` Firebase project once the `FIREBASE_SERVICE_ACCOUNT` repository secret (service account JSON key) exists. The public Firebase web config lives in `.env.production`.

## Invoicing and payments (in progress)

Invoicing is being built in stages; see the plan in the project thread. What exists so far:

- `shared/`: money, tax and date helpers used by both the app and the server. All amounts are whole cents (CAD). HST is 13% of the taxable subtotal after discounts, rounded half a cent away from zero, and is only added when an HST number is saved in billing settings.
- `functions/`: Cloud Functions project for everything that touches money. Nothing is deployed from it until the repository variable `DEPLOY_FUNCTIONS` is set to `true`, which needs the Blaze plan.
- Security rules: billing collections are admin-read-only; only server functions write them. Crews and unlisted accounts can't read any of it. `invoiceLinks`, `counters`, `stripeEvents` and `emailEvents` are closed to every browser.

### Backups

Run **Actions > Back up database** before every billing release:

- `export-now` copies the whole database to `gs://clearview-routes-backups/exports/<time>`.
- `enable-schedules` turns on Firestore's daily backups (kept 7 days) and weekly backups (kept 14 weeks).
- `show-status` lists schedules and recent backups, and prints the database's region.

The service account in `FIREBASE_SERVICE_ACCOUNT` needs the **Cloud Datastore Owner** and **Storage Admin** roles for this (Google Cloud console > IAM). Backups need the Blaze plan.

### Rolling back

Billing data lives only in new collections, so routes, jobs and customers are untouched by a rollback. Roll hosting back from Firebase console > Hosting > release history, and redeploy functions from the previous commit. A backup restores into a new database first so it can be checked before anything is switched over.
