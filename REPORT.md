# ClinicQueue: complete project report

This report explains the whole system to a reader who has never seen it: the problem, how the app works, what it is
built with, and why each decision was made. You do not need to read the code first.

## Contents

1. [Summary](#1-summary)
2. [The problem](#2-the-problem)
3. [Who uses it](#3-who-uses-it)
4. [The complete workflow](#4-the-complete-workflow)
5. [System architecture](#5-system-architecture)
6. [What is used and why](#6-what-is-used-and-why)
7. [How the order of the queue is decided](#7-how-the-order-of-the-queue-is-decided)
8. [How the waiting time is estimated](#8-how-the-waiting-time-is-estimated)
9. [When the doctor is late or not coming](#9-when-the-doctor-is-late-or-not-coming)
10. [Come back with report](#10-come-back-with-report)
11. [Live updates and phone alerts](#11-live-updates-and-phone-alerts)
12. [When the internet drops](#12-when-the-internet-drops)
13. [Database](#13-database)
14. [Security and privacy](#14-security-and-privacy)
15. [Web app](#15-web-app)
16. [Testing](#16-testing)
17. [Limits and future work](#17-limits-and-future-work)
18. [Where to find things in the code](#18-where-to-find-things-in-the-code)
19. [Glossary](#19-glossary)

## 1. Summary

ClinicQueue shows patients, before they leave home, whether a doctor is in, late or not coming, how many people are
waiting and how long the wait will be. A patient takes a token on the phone and follows the queue live. The clinic runs
the same queue from one screen, with a doctor's screen and a waiting-room TV.

- It runs as **one program with one database file**. No paid service is needed.
- It has **no machine learning model**. The waiting time comes from simple statistics on the doctor's own past
  consultations. Section 8 explains the method and why it was chosen.
- It is built for ordinary Indian clinics: walk-ins, online tokens, paper slips and patients without a smartphone all
  share one queue.

## 2. The problem

The idea came from a real trip: 1.5 hours of travel to a clinic, only to learn that the doctor was not available.

Most small clinics use a paper register and a receptionist who calls out names. This causes trouble on both sides:

| For patients | For the clinic |
|---|---|
| They cannot know if the doctor has come | The receptionist answers "how long?" all day |
| They cannot know how many people are ahead | The waiting room is crowded |
| Tokens may be finished when they arrive | A missing patient holds up the line |
| A delay or an urgent case is not explained | Changing the order leads to arguments |

Large hospitals in China show queues on the phone and message patients when their turn is near. ClinicQueue brings that
idea to a small clinic, and adds what such clinics need: doctors who come late, walk-ins mixed with online patients, and
patients who go to an outside lab and return another day.

**Out of scope on purpose:** payments, prescriptions, medical records and video consultation. The project solves the
queue and does not try to be hospital software.

## 3. Who uses it

| Person | Screen | Login |
|---|---|---|
| Patient | Clinic page, live token page | None |
| Receptionist | Desk: the full queue with every action | Yes |
| Doctor | Doctor's screen: current patient and "Next patient" | Yes |
| Clinic owner | Setup, queue rules, staff, reports | Yes |
| Everyone in the waiting room | TV screen | None (private link) |
| Platform admin | Approval of new clinics | Yes |

**Why patients do not log in.** A sick person, or their parent, should not have to create an account to stand in a
queue. The token has a secret link that cannot be guessed, and the phone remembers it.

**Why clinics need approval.** Anyone could register a clinic under a false name. A new clinic is visible to patients
only after the platform admin has checked it.

## 4. The complete workflow

```mermaid
flowchart TD
  A[Patient checks the clinic page] --> B{Doctor coming?}
  B -- "No / late" --> A2[Patient stays home<br/>or comes later]
  B -- Yes --> C[Takes a token<br/>from home, at the door or at the desk]
  C --> D[Waits anywhere<br/>and follows the live token]
  D --> E[Reaches the clinic<br/>and is checked in]
  E --> F[Called by reception or the doctor<br/>phone, TV and voice]
  F -- "Not present" --> D
  F --> G[With the doctor]
  G -- "Quick test, same sitting" --> H[Keeps the token<br/>and returns]
  H --> F
  G -- "Test at an outside lab" --> I[Report pass<br/>valid for 7 days]
  I --> D
  G --> J[Done]
```

1. **Before leaving home.** The clinic page shows each doctor's status, the people waiting and the wait for a new token.
2. **Taking a token.** There are three ways, and all go into the same queue:
   - *online*, from home;
   - *QR code* at the clinic door, which also marks the patient as arrived;
   - *walk-in*, added by reception with only a name. A paper slip can be printed.
3. **Waiting.** The token page shows the people ahead, a waiting time range and the expected time of the turn. If the
   patient has given a travel time, the app says when to leave.
4. **Arriving.** The patient scans the QR code at the door, or reception marks them as arrived.
5. **Being called.** One press of **Call next** finishes the current patient, calls the next one, and updates the phone,
   the TV and the doctor's screen.
6. **After the consultation.** The visit is finished, or the patient goes for a test, or gets a report pass.

### States of a token

```mermaid
stateDiagram-v2
  [*] --> waiting
  waiting --> called: Call next
  called --> in_consult: Came in
  called --> done: Done / next call
  in_consult --> done: Done / next call
  called --> waiting: Not here (moved back)
  waiting --> no_show: Missed twice
  called --> no_show: Missed twice
  called --> parked: Sent for a test
  in_consult --> parked: Sent for a test
  parked --> waiting: Back
  waiting --> cancelled: Cancelled
  waiting --> moved: Next sitting / other doctor
```

The server checks the state before every action. "Done" is refused for a patient who was never called, for example.

### One model for every clinic type

**Clinic → doctor (or service counter) → sitting → queue of tokens.**

A *sitting* is one period of a doctor's day, such as 9 am to 2 pm. Each sitting has its own queue. This one idea covers a
single doctor, several doctors in one clinic, a visiting doctor who comes on Thursdays, a lab counter, and two doctors
who share one line.

A doctor can work in three ways:

| Mode | Meaning | Typical use |
|---|---|---|
| Tokens | First come, first served | Most Indian clinics |
| Slots | Patients pick a time | Specialists |
| Slots and walk-ins | Some slots are kept for people who walk in | Dentists |

## 5. System architecture

```mermaid
flowchart LR
  subgraph Browsers
    P[Patient's phone]
    R[Reception desk]
    D[Doctor's screen]
    T[Waiting-room TV]
  end
  subgraph "One Node.js program"
    API[HTTP API<br/>app.ts]
    WS[WebSocket<br/>app.ts]
    L[Queue logic<br/>visits, sessions, passes]
    E[Order and estimate<br/>engine.ts]
    N[Alerts<br/>notify.ts]
  end
  DB[(SQLite file)]
  PUSH[Browser push service]
  P & R & D & T --> API
  WS -. "something changed" .-> P & R & D & T
  API --> L --> E
  L --> DB
  L --> N --> PUSH -.-> P
  L --> WS
```

What happens when reception presses **Call next**:

1. The browser sends the action together with the **version** of the queue it was showing.
2. The server checks the login and the version. If another desk changed the queue a moment earlier, the action is refused
   and the screen refreshes. Two people can therefore never call the same patient twice.
3. In one database transaction, the current patient is finished, the next one is chosen and called, and the action is
   written to the activity log together with a copy of the old state for **Undo**.
4. The server tells every connected screen that this queue has changed.
5. Each screen fetches the new state that it is allowed to see.

**Why the WebSocket sends only "something changed".** The same event goes to reception, which may see names, and to
patients, who may not. If the event carried data, a mistake could leak names. Here each screen asks again through the
normal API, where permissions are checked in one place.

## 6. What is used and why

| Part | Choice | Why |
|---|---|---|
| Language | TypeScript, on server and web | Mistakes in data shapes are found before running, and one language covers the project |
| Server | Node.js | Keeps many live connections open cheaply. Its built-in cryptography and SQLite mean nothing extra has to be installed or compiled |
| Web framework | Fastify | Small and fast, with official plugins for WebSocket, cookies and files |
| Database | SQLite (`node:sqlite`) | A clinic's data fits easily in one file. There is no database server to run, and a backup is a file copy |
| Live updates | WebSocket | The server speaks first, so a call appears on the TV at once. Asking every few seconds would be slower and waste data |
| Phone alerts | Web Push | Free, and works when the page is closed. SMS and WhatsApp cost money per message |
| Web app | Preact | Works like React at a fraction of the size, which matters on slow phones |
| Build | The TypeScript compiler only | Modern browsers load modules directly, so a bundler is not needed |
| QR codes | qrcode-generator | Drawn in the browser, so no link is sent to another website |
| Tests | Node's own test runner | No extra tool |

**Why not Python, although an earlier version was in Flask?** Live connections, push encryption and SQLite are all built
into or well supported in Node, and the web app needs TypeScript anyway.

**When SQLite would stop being enough.** SQLite allows one writer at a time. Queue actions are tiny, so this is no
problem for normal use, but a service for a whole state should move to PostgreSQL.

## 7. How the order of the queue is decided

Every waiting patient has a hidden **position number**, and the lowest goes first. For a token it is the time of joining.
For a slot it is the time of the slot. To move someone, the app gives them a number between two neighbours, so nobody
else has to be renumbered.

Real clinics are not purely first come, first served. These rules are applied openly and are the same for everyone.
Each clinic can change them.

| Situation | Default rule | Why |
|---|---|---|
| Urgent case | Goes first, and everyone sees "Urgent patient added" | Safety comes first, and an explained delay causes less anger |
| Elderly, pregnant, disabled | Goes in after 2 patients | Real help without stopping the line |
| Only showing reports | One short visit after every 3 regular patients | A 3-minute visit should not wait two hours |
| Not present when called | Moved back 3 places. The token closes at the second miss | People step out for a minute. Losing the token at once is too harsh, holding up everyone is unfair |
| Sent for a test, same sitting | Goes in after 1 patient, same token | The doctor is in the middle of this case |
| Returns with a report pass | Goes in after 2 patients | See section 10 |
| Reception changes the order | A reason is required and shown | Changes cannot be secret |
| Sitting ends with people waiting | They move to the next sitting, at the front | They already waited once |

**Protecting walk-ins.** If online tokens took every place, people without smartphones would lose. When a sitting has a
token limit, only 60 % of it can be taken online.

**Stopping misuse without paid SMS checks.** One mobile number can hold 3 tokens in a sitting (for a family), the same
name cannot take two, and a number with 3 no-shows in 30 days cannot take online tokens at that clinic for a while.

## 8. How the waiting time is estimated

The code is in [`server/engine.ts`](server/engine.ts).

### Step 1: how long does a visit take?

Every kind of visit starts with a time that the clinic enters, such as 10 minutes for a new consultation. The app then
learns from the doctor's own finished visits of that kind (the latest 40, at most 60 days old):

1. The shortest and longest 10 % are ignored. Someone may have forgotten to press "Done".
2. The rest is averaged together with the clinic's own number, which counts as 5 visits:

```
expected minutes = (clinic's number × 5 + sum of real visits) ÷ (5 + number of real visits)
```

*Example.* The clinic says 10 minutes. After trimming there are 16 real visits with an average of 7 minutes:
(10 × 5 + 7 × 16) ÷ 21 = **7.7 minutes**. A new doctor starts at the clinic's number, and the estimate moves towards the
real speed as data comes in.

### Step 2: add up the work ahead

- **The patient with the doctor now** counts with the time that is left. If they are over the expected time, a small
  remainder is used, never a negative number.
- **Each patient ahead** adds the expected time of their kind of visit.
- **Online patients who have not arrived** count a little less, because some never come. The clinic's own no-show rate
  is used (it starts from 8 %).
- **Two doctors on one line:** the total is divided by two.
- **Before the doctor arrives,** counting starts at the planned or newly announced time. **During a break,** it starts
  when the break ends.

### Step 3: show a range, not a false promise

"27 minutes" sounds exact, and it is not. The app also adds up how much visits usually vary and shows a range in steps
of 5 minutes.

*Example.* A visit takes 8 minutes, and typically varies by 4. The current patient has been inside for 4 minutes. Three
people are ahead, and one of them booked online and has not arrived (no-show rate 10 %):

```
4 (rest of the current visit) + 8 + 8 + 8 × 0.9 = 27.2 minutes
shown to the patient: 20–40 min
```

The upper side is deliberately wider. A doctor running longer than expected is common, and a patient who is told too
short a time is let down.

### Step 4: say "unknown" when it is unknown

If the doctor is called away to an emergency, nobody knows when they will return. The app then shows no number at all.

### Why not machine learning?

- **There is no real data yet.** A model trained on invented data would only learn our own assumptions.
- **A new clinic must work on the first day,** without any history.
- **It can be explained.** Every part of the sum above can be checked by hand.
- The app stores the estimate given to each patient and the real wait. The owner's report shows how often it was right,
  and a later model would have to beat that number.

## 9. When the doctor is late or not coming

This is the reason the project exists, so each situation has its own status:

| What happened | What patients see |
|---|---|
| Doctor is late | "Running late" with the new time, and a new waiting time |
| Nobody confirmed the arrival 15 minutes after the start | "Arrival not confirmed". The app does not claim that the doctor is on time |
| Short break | "Short break", with the time it ends |
| Called away to an emergency | "Called away", without a waiting time |
| Leave planned in advance | Online tokens close, and every patient with a token is told |
| Cancelled at the last minute | Every patient with a token is told at once, and tokens can move to the next sitting |
| Another doctor sits in | The new name is shown, and patients can keep or cancel the token |
| No tokens left | "All tokens are taken", shown before anyone travels |

## 10. Come back with report

In most Indian clinics there is no lab. The doctor asks for a blood test or an X-ray, the patient goes to a diagnostic
centre and gets the report hours or a day later. Coming back only to show it usually means a new token at the end of the
line: a two-hour wait for a three-minute visit.

With a **report pass**, the doctor or reception presses **Come back with report**:

- The pass is valid for 7 days, for the same doctor. Days on which the doctor was not available are added.
- The patient taps "I have my reports" and picks a sitting. Reception can do it for patients without a phone, who get a
  printed pass.
- The visit goes in after 2 patients, as a short visit. It is allowed even if all tokens are taken.
- It works once. If the clinic cancels that visit, the pass becomes valid again.

**Why after 2 patients and not first?** People who have been waiting should not see others pass straight through. A short
visit after two patients is quick for one and hardly noticed by the rest.

## 11. Live updates and phone alerts

- **On an open page** everything changes live. If the live connection is lost, the page reconnects by itself and also
  asks again every minute.
- **With the page closed** the phone gets a notification, if the patient allowed it: a few patients ahead, leave now,
  you are next, it's your turn, doctor late, sitting cancelled. Each position alert is sent only once per token.
- **Without a smartphone** the TV shows the token number and can say it aloud, and the paper slip has the number.

**Limits set by browsers.** Notifications need a secure (https) address. They also work on `localhost`, but not on a phone
that opens the demo through the Wi-Fi address. An iPhone must first add the page to its home screen.

## 12. When the internet drops

The desk must not stop when the Wi-Fi does. If an action cannot be sent, the desk stores it in the browser, shows
"1 action waiting for the internet", and sends everything in the same order when the connection returns.

**The hard part** is a request that reached the server although its answer was lost. Sending it again would call two
patients. Every action therefore carries its own number. The server remembers recent numbers, and answers a repeated one
with the first result instead of doing it again.

**Undo is never stored for later.** Minutes afterwards, it could undo the wrong thing.

## 13. Database

SQLite creates the file at the first start ([`server/db.ts`](server/db.ts)). Times are stored in UTC and shown in Indian
time.

| Table | Content |
|---|---|
| `clinics` | Name, address, status (waiting, approved, suspended) and queue rules |
| `users`, `auth_sessions` | Staff accounts with their role, and current logins |
| `doctors`, `schedules`, `exceptions` | Doctors and counters, weekly timetable, leave, holidays, substitutes |
| `visit_types` | New consultation, follow-up, showing reports… with the usual minutes |
| `sessions` | One sitting on one date: status, arrival, delay, token limit, version number |
| `visits` | One token: patient, position, state and all times |
| `report_passes` | Passes, who got them and whether they were used |
| `messages`, `alerts_sent`, `push_subs` | Messages to patients, alerts already sent, phones to notify |
| `audit` | Who did what and when, with the old state for Undo |

The times stored in `visits` (joined, arrived, called, started, ended) are the source of the waiting time estimates and of
all reports.

## 14. Security and privacy

| Risk | What the app does |
|---|---|
| Stolen passwords | Only scrypt hashes with a random salt are stored. Five wrong tries lock the login for 10 minutes |
| Staff doing more than allowed | Every request checks the role and the clinic. A doctor's login works only for that doctor's queue |
| Reading other patients' data | Public pages and the TV show token numbers only |
| Guessing token links | Links contain 128 random bits |
| "Arriving" from home | Check-in needs the code in the QR sticker at the door |
| Many fake tokens | Limits per number, per sitting and per internet address |
| Keeping data too long | Names, numbers and messages are erased 90 days after the visit. Each clinic can choose 30 to 730 days. The times stay, without a person |

**Known weak points.** Anyone who has a token's link can cancel that token. A mobile number is not verified, so somebody
who knows it can find that number's tokens at a clinic. Checking numbers by SMS would solve the second point. The code
for it exists, but it is switched off because every SMS costs money.

## 15. Web app

- **Made for its place of use.** The patient page is made for a phone, the desk for a computer or a phone, the TV for
  reading across a room, and the doctor's screen has one large button.
- **Colour has a meaning:** green for in the queue, amber for soon or delayed, coral for your turn, red for a problem.
- **Movement explains change.** When the order changes, rows slide to their new place, so staff can see what happened.
  Movement is reduced if the device asks for it.
- **Keyboard at the desk:** Space calls the next patient, `?` shows all shortcuts.
- **Large text:** the "Aa" button makes everything bigger, for elderly patients.

## 16. Testing

There are 90 automatic tests. They use a database in memory and a clock that can be stopped, so "15 minutes later" is
tested in milliseconds.

[docs/CASES.md](docs/CASES.md) lists 94 real situations, each with a short code such as `D-LATE`. The tests name 74 of
them. The other 20 are mostly about screens, for example keyboard shortcuts, printing and large text, and were checked by
hand.

The [demo video](README.md#demo-video) is a recording of the real app, driven by a script. It is not a mock-up.

## 17. Limits and future work

- **Not used in a real clinic yet.** All demo data is made up, so the accuracy shown in the demo's reports says nothing
  about real accuracy.
- **Notifications** were tested in Chrome on a computer, not on many phones.
- **English only,** and Indian time only.
- **One server.** If it stops, the queue stops. A real installation needs hosting, https and a daily backup.
- **Possible next steps:** a trial in one clinic, a view-only link for sharing a token, local languages, number checks by
  SMS, and a comparison of the estimate with a trained model once real data exists.

## 18. Where to find things in the code

| Question | File |
|---|---|
| Who is next, and how long is the wait? | `server/engine.ts` |
| Joining, calling, missing, moving, undo | `server/visits.ts` |
| Doctor arrives, is late, takes a break, cancels | `server/sessions.ts` |
| Report pass | `server/passes.ts` |
| What each screen may see, and the alerts | `server/views.ts` |
| Logins, clinic setup, reports | `server/admin.ts` |
| Notifications | `server/notify.ts` |
| Erasing old personal data | `server/privacy.ts` |
| All web addresses and live updates | `server/app.ts` |
| Tables | `server/db.ts` |
| Reception desk, doctor's screen | `web/src/pages/staff/Desk.tsx`, `Cabin.tsx` |
| Patient's token page, TV | `web/src/pages/TokenPage.tsx`, `Display.tsx` |
| Offline storage of desk actions | `web/src/lib.ts` |

## 19. Glossary

| Word | Meaning |
|---|---|
| Token | A patient's number and place in one queue |
| Sitting | One period of a doctor's day with its own queue ("session" in the code) |
| Walk-in | A patient added at the desk, without booking |
| Checked in | The patient is known to be at the clinic |
| Report pass | The right to return once with test reports without a new long wait |
| No-show | A patient who did not come when called |
| WebSocket | A connection that stays open, so the server can send news at any time |
| Web Push | Notifications from a website, also when it is closed |
| Transaction | A group of database changes that happen completely or not at all |
