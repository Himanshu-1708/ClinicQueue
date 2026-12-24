# Demo guide

This guide shows the complete ClinicQueue workflow in about 15 minutes, using ready-made accounts.
The same workflow is in the [demo video](README.md#demo-video).

## Before you start

1. Run `setup.bat` once (see the [README](README.md#run-it-on-windows)).
2. Double-click `start-demo.bat`. After about 20 seconds the browser opens http://localhost:8080.

Every start makes a **new demo morning**. The demo has its own clock, which starts at **10:45 am**, so doctors are in and
patients are waiting at any time of day. Nothing you change can break the demo: start it again and everything is back.

## Demo logins

**The password of every account is `demo1234`.**

Open http://localhost:8080/staff/login. In the demo, this page has a **button for every account**, so you can log in with
one click. To log out, use the arrow icon at the top right.

| Clinic | Reception | Doctor | Owner |
|---|---|---|---|
| **Sunrise Family Clinic** (one doctor) | `reception.sunrise@demo.clinic` | `doctor.sunrise@demo.clinic` | `sunrise@demo.clinic` |
| **CityCare Polyclinic** (three doctors, one is late) | `reception.citycare@demo.clinic` | `doctor.citycare@demo.clinic` | `citycare@demo.clinic` |
| **Smile Dental Care** (time slots and walk-ins) | `reception.smile@demo.clinic` | `doctor.smile@demo.clinic` | `smile@demo.clinic` |
| **Clear Vision Eye Clinic** (a patient is away for eye drops) | `reception.clearvision@demo.clinic` | `doctor.clearvision@demo.clinic` | `clearvision@demo.clinic` |
| **Precision Diagnostics** (a lab, two desks on one queue) | `reception.precision@demo.clinic` | | `precision@demo.clinic` |
| **Green Leaf Physiotherapy** (waiting for approval) | | | `greenleaf@demo.clinic` |

| Platform admin | `admin@demo.clinic` |
|---|---|

Patients do not log in. All people, numbers and clinics are made up. The accounts exist only in the demo database on your
own computer.

## Open three windows

Seeing one action change several screens is the best part of the demo. Put these next to each other:

| Window | Open | Tip |
|---|---|---|
| **A. Patient** | http://localhost:8080/c/sunrise-family-clinic-kothrud | Make it narrow, like a phone |
| **B. Reception** | http://localhost:8080/staff/login, then **Sunrise reception** | |
| **C. TV** | http://localhost:8080/tv/sunrise-family-clinic-kothrud?key=demotv-sunrise | Press **Turn on sound** to hear the calls |

## The complete workflow

### 1. The patient takes a token (window A)

1. The page shows that Dr. Asha Rao is in, token 11 is being served and 7 people are waiting.
2. Click **Take a token**. Name: Tara Menon, mobile: 98765 43210, travel time: 20 min. Click **Confirm token**.
3. Tara gets **token 19**. Her page shows the people ahead, the expected wait and the time of her turn.
4. Optional: click **Turn on alerts** and allow notifications.

### 2. Reception calls patients (window B)

1. Click **Open queue** on the morning sitting, then **Call next**.
2. Token 12 is called. Watch the other windows: Tara moves up one place and the TV shows 12.
3. Click **Undo last action** and see everything go back. Then call token 12 again.

### 3. A patient is not there

Click **Not here** on the called patient. They move back 3 places and keep the token. At a second miss it is closed.

### 4. An emergency

1. Click **Add walk-in patient**. Name: Suresh Pillai, priority: **Urgent / emergency**. Click **Give token**.
2. He is now first in the queue. Tara's page explains it: "Urgent patient added".

### 5. The doctor's screen

1. In window B click **Doctor's screen**. This is all a doctor needs: the current patient and **Next patient**.
2. Click **Break 15 min**. Tara's page says "Short break" and her wait becomes longer. Click **I'm back**.
3. Go back with **Full reception desk**.

### 6. Come back with report

1. Call the next patient, then click **Come back with report** and type `CBC, chest X-ray`. The patient gets a pass for 7 days.
2. Click **Patient with report pass** and search `meera`. Meera Jadhav was here yesterday and now has her reports.
3. Click **Add to queue**. She goes in after two patients, not at the end.

### 7. Tara's turn

Click **Call next** until token 19 is called. Her page turns coral: **It's your turn!**

### 8. The doctor is not coming

This is the situation the project was made for.

1. In window A open http://localhost:8080/c/citycare-polyclinic-baner. **Dr. Kavita Iyer** is running late.
2. Take a token with her and choose a time slot.
3. In window B log in as **CityCare reception** and open Dr. Kavita Iyer's sitting (11:00 am).
4. Click **⋯** next to *Stop new tokens*, then **Cancel this sitting**.
5. Window A changes at once: the patient is told not to come, and the token moves to the front of the evening sitting.

### 9. The clinic owner

Log in as **Sunrise owner** and open **Clinic setup**:

- **Reports:** waiting time, busiest hours and how accurate the estimates were.
- **Queue rules:** change "Moved back by" to 5 and try **Not here** again.
- **Doctors & timetable**, **Leave & holidays**, **Staff**, and **TV & door QR** with a poster to print.

### 10. The platform admin

Log in as **Platform admin**. Green Leaf Physiotherapy is waiting. Click **Approve**, and patients can find it in the search.

## More to try

| Try | How |
|---|---|
| Internet drops | At the desk press F12, open **Network** and change *No throttling* to *Offline*. Click **Call next**: the action is saved. Change it back, and the action is sent by itself |
| Keyboard at the desk | Space calls the next patient, `?` shows all shortcuts |
| Two desks on one queue | Log in as **Precision reception** and type `Desk 1` in "This desk" |
| Same patient twice | Take a token again with the same name and number: the app shows the existing token |
| Lost page | On the clinic page click **Find my token** and enter the mobile number |
| Large text | Click **Aa** at the top |

## From a phone on the same Wi-Fi

Run `start-demo.bat wifi` in a terminal and allow Node.js in the Windows firewall message. Then open
`http://<IP address of the computer>:8080` on the phone. Notifications do not work this way, because browsers allow them
only on https or localhost. Use this only on a network you trust, since the demo passwords are public.
