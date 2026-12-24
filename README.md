# ClinicQueue

A live queue for local clinics. Patients see whether the doctor is in, late or not coming **before they leave home**, take a
token on their phone and follow the queue live. The clinic runs the same queue from one screen, with a doctor's screen and
a waiting-room TV.

![Four screens of the app changing together](docs/preview.gif)

**[Watch the demo video](#demo-video)** · **[Demo guide with all logins](DEMO.md)** · **[Full project report](REPORT.md)**

> Student project by **Himanshu** and **Mayank**. The idea came from a real 1.5-hour trip to a clinic where the doctor was
> not available.

## Demo video

The complete workflow in 4 minutes, without sound. Reception, doctor, TV and the patient's phone are shown side by side:

https://github.com/user-attachments/assets/d7cab715-5fc4-41ff-9981-100e881f5cab

Download: [clinicqueue-demo.mp4](docs/clinicqueue-demo.mp4?raw=true) (6 MB)

## What it does

**For patients** (no app, no login)

- Doctor's status, people waiting and the wait for a new token, live.
- Tokens from home, by QR code at the door, or at the desk.
- A live token page with a waiting time range, and free phone alerts such as "leave now" and "it's your turn".

**For the clinic**

- One **Call next** button that updates the phone, the TV and the doctor's screen at once.
- Late, break, emergency or leave: one action tells every patient.
- Fair, open rules for urgent, elderly, missing and report-showing patients.
- **Come back with report:** a patient who needs an outside lab returns later without a new long wait.
- Works through internet drops, and every action is logged. The last one can be undone.
- Reports on waiting time, busiest hours and the accuracy of the estimates.

It fits single-doctor clinics, several doctors, time slots, dental, eye and children's clinics, and lab counters.

## How it works

```mermaid
flowchart LR
  A[Patient checks<br/>the doctor's status] --> B[Takes a token<br/>home, door or desk]
  B --> C[Follows the queue<br/>on the phone]
  C --> D[Called on phone,<br/>TV and by voice]
  D --> E[Sees the doctor]
  E -- tests at a lab --> F[Report pass]
  F --> C
  D -- not present --> C
```

| Patient's phone | Reception desk |
|---|---|
| ![Live token page](docs/patient.png) | ![Reception desk](docs/desk.png) |

The waiting time is **not** a machine learning model. It is calculated from the doctor's own past consultations, and the
[report](REPORT.md#8-how-the-waiting-time-is-estimated) explains the method with an example.

## Run it on Windows

You need [Node.js](https://nodejs.org) 22.18 or newer. Nothing else has to be installed.

1. Download or clone this repository.
2. Double-click **`setup.bat`** once.
3. Double-click **`start-demo.bat`** and log in with an account from the [demo guide](DEMO.md).

To start with an empty database, use **`start.bat`**. It creates a platform admin and writes the password to
`data/ADMIN_PASSWORD.txt`.

<details>
<summary>Run it on Linux or macOS (not tested)</summary>

```
npm ci && npm run build
npm run seed
DATA_DIR=data/demo node server/main.ts
```

</details>

## Built with

| Part | Technology |
|---|---|
| Server | Node.js, TypeScript, Fastify, SQLite (built into Node) |
| Live updates and alerts | WebSocket, Web Push |
| Web app | TypeScript, Preact |
| Tests | Node's test runner, 90 tests |

There are no paid services: no SMS, no payment gateway, no cloud account.

## Project structure

```
server/     API, queue logic, waiting time estimate, alerts
web/        web app: patient, reception, doctor, TV, owner and admin screens
tests/      automatic tests
tools/      web build and demo data
docs/       demo video, pictures and the list of all situations (CASES.md)
REPORT.md   how everything works, and why
DEMO.md     demo logins and guided workflow
```

Run the tests with `npm test`.

<details>
<summary>Settings (environment variables)</summary>

| Name | Meaning |
|---|---|
| `PORT`, `HOST` | Address of the server (8080, all networks) |
| `DATA_DIR` | Folder of the database (`data`) |
| `ADMIN_LOGIN`, `ADMIN_PASSWORD` | Platform admin made at the first start |
| `COOKIE_SECURE=1` | Set this when the app runs behind https |
| `VAPID_SUBJECT` | Contact address for the push services (`mailto:` or `https:`) |
| `OTP_PROVIDER` | `off`, or `screen` to try number checks without SMS |

</details>

## Limits

ClinicQueue has not been used in a real clinic yet, and all demo data is made up. Phone notifications need an https address.
More in the [report](REPORT.md#17-limits-and-future-work).

## Authors

- **Himanshu** ([@Himanshu-1708](https://github.com/Himanshu-1708))
- **Mayank** ([@Mayank-1708](https://github.com/Mayank-1708))
