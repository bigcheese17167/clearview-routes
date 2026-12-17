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
cp .env.example .env.local   # fill in from Firebase console > Project settings > Web app
npm run dev
npm run test:rules           # security rules tests (needs Java 25)
```

## Deploy

Pushing to `main` runs lint, build and the rules tests, then deploys hosting and rules once these repository secrets exist: `FIREBASE_SERVICE_ACCOUNT` (service account JSON), `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`.
