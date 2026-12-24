# ClinicQueue — every case the system must handle

This list was the specification of the project. The short codes are used in the tests and in the code.

## 0. The idea in one line

A patient should never travel to a clinic and find the doctor absent, and should never sit in a waiting room for an hour
not knowing when their turn comes. The clinic should run its queue with a few taps instead of a register and shouting names.

## 1. Who uses it

| Role | Device | What they need |
|---|---|---|
| Patient | own phone (web page, installable) | doctor status, token, live wait, alerts |
| Patient without smartphone | none / basic phone | paper token number + TV screen in the clinic |
| Receptionist | phone / tablet / PC at the desk | add walk-ins, check-in arrivals, call, skip, pause |
| Doctor | phone / PC in the cabin | "next patient", break, see who is next |
| Clinic owner / admin | any | doctors, timings, settings, staff, reports |
| Waiting-room TV | any screen with a browser | now serving, next tokens, sound call-out |
| Platform admin | any | approve clinics before they appear publicly |

## 2. Every type of clinic

The model is: **Clinic → Doctors (or service counters) → Sessions (a doctor's sitting on a day) → Queue of visits.**

| Clinic type | How it maps |
|---|---|
| Single-doctor clinic | 1 doctor, 1–2 sessions a day (e.g. 10:00–13:00 and 18:00–21:00) |
| Polyclinic / multi-speciality | many doctors, each with an own queue; patient picks doctor or speciality |
| Doctor who visits on fixed days ("visiting consultant") | sessions only on those weekdays; other days show "not available today, next on Thu" |
| Specialist with fixed appointments | queue mode **slots** (e.g. 10:00, 10:15 …) |
| Typical Indian walk-in clinic | queue mode **tokens** (first come, first served) |
| Mixed | queue mode **hybrid**: some slots kept for booked patients, walk-ins fill the gaps |
| Dental / physio (long, variable visits) | visit types with their own durations (cleaning 20 min, root canal 45 min) |
| Eye clinic (dilation drops: wait 20–30 min, then see doctor again) | "sent for test / drops — comes back" step (case Q-PARK) |
| Paediatric (vaccinations) | visit type "vaccination", may go to nurse counter |
| Diagnostic lab / sample collection | a **service counter** instead of a doctor (same queue engine) |
| Clinic with a nurse doing vitals first | optional pre-step "vitals" before the doctor |
| Clinic with 2 doctors sharing one queue | one queue served by several doctors (whoever is free calls next) |

## 3. Doctor / session cases (the cause of the 1.5-hour wasted trip)

| ID | Case | What the system does |
|---|---|---|
| D-SCHED | Normal schedule | Weekly timings per doctor; public page shows today's sessions and status |
| D-NOTYET | Session not started, doctor not arrived | "Expected 10:00". Wait estimate counts from expected start |
| D-LATE | Doctor running late | Reception/doctor taps "late by 30 min" or sets new arrival time → all patients notified, estimates shift |
| D-ARRIVED | Doctor arrives | Status "Doctor is in"; patients notified "doctor has arrived" |
| D-NOARRIVE | Expected time passed, nobody marked arrival | After 15 min: status shows "Not confirmed yet" (honest, not "on time") and reception is reminded |
| D-ABSENT | Doctor on leave today (planned) | Set in advance → public page "Not available today"; booking closed; booked patients notified at once |
| D-CANCEL | Session cancelled at the last minute | One tap "cancel today's session" → every token holder notified ("Do not come"), tokens marked cancelled; optional: move them to next session with priority |
| D-BREAK | Short break (tea, phone call) | "Break until 11:30" → estimates pause, patients see it |
| D-EMERG | Doctor called away to an emergency (surgery, hospital) | "Away – emergency, return not known" → patients told; estimate shows "unknown" instead of a fake number; when back, it resumes |
| D-LEFT | Doctor leaves before finishing the queue | Remaining patients notified: either "will be seen in evening session (priority)" or "cancelled" |
| D-OVERRUN | Session time over but patients still waiting | Clinic chooses: keep serving (default) or close; patients beyond limit told early |
| D-QUOTA | Daily token limit reached | "Today's tokens full" — public page says so *before* the patient travels; optional waitlist |
| D-STOPNEW | Doctor stops new tokens early (e.g. leaving at 1 pm sharp) | "No new tokens" but existing tokens still served |
| D-HOLIDAY | Clinic-wide holiday | All doctors unavailable that date |
| D-SUBST | Another doctor sits in place of the usual one | Session shows the substitute's name; patients notified ("Dr B will see patients today") so they can cancel |
| D-SPLIT | Two doctors share one queue | Each "call next" takes the next patient; "now serving" shows two tokens |

## 4. Patient / token cases

| ID | Case | What the system does |
|---|---|---|
| P-REMOTE | Takes token from home (online) | Only while booking is open and doctor not absent; gets token + live page |
| P-WALKIN | Walks in, reception adds them | Token printed / written / shown; phone optional |
| P-QR | Scans QR at the clinic door | Takes token on own phone and is automatically "arrived" |
| P-NOPHONE | No smartphone / elderly | Reception adds with name only; the TV screen and the sound call-out are their tracking |
| P-ARRIVE | Remote patient reaches clinic | Taps "I'm here" (on QR scan) or reception checks them in |
| P-NOTARRIVED | Remote patient's turn comes but not checked in | Clinic setting: call anyway or skip to next arrived patient; patient alerted "your turn — you are not checked in" |
| P-LATE | Patient late for their turn | Grace period (setting, e.g. 5 min) then **moved back N places** (not thrown out); after 2nd miss → no-show |
| P-NOSHOW | Never comes | Marked no-show at session end; counts in reports; repeated no-shows can be limited from remote booking |
| P-CANCEL | Patient cancels | Token freed, everyone behind moves up and estimates improve |
| P-RESCHED | Wants another session/day | Cancel + new token; slot mode: pick another slot |
| P-DUP | Same phone takes 2 tokens for same doctor/session | Blocked (shows existing token); a family member uses "for someone else" with a different name (limit per phone) |
| P-FAMILY | Parent books for child / several family members | Several tokens on one phone allowed up to limit (setting, default 3), each with own name |
| P-SPAM | Someone books many fake tokens | Per-phone limit, remote-booking cap per session (e.g. 50%), remote tokens that never check in are released, repeated no-shows limit |
| P-EMERG | Emergency patient walks in | Reception inserts as **urgent** at the front; everyone else sees "1 urgent patient added" so the delay is explained |
| P-PRIORITY | Elderly, pregnant, disabled, follow-up "only to show report" | Priority flag (clinic policy) — placed earlier by rule, not hidden |
| P-REPORT | "Only showing reports" quick visit | Visit type with short duration; clinic can interleave (e.g. 1 report visit after every 3 normal) |
| P-PARK | Sent for test / X-ray / eye drops, comes back | Status "away for test"; when back, rejoins at the front (or after 1 patient) — no new token |
| P-TRANSFER | Doctor sends patient to another doctor in same clinic | Moved to that doctor's queue with priority, history kept |
| P-REVISIT | After consult, needs to show something again same session | "Return" re-inserts near front |
| P-WRONGDOC | Patient booked wrong doctor | Reception moves token to correct doctor's queue |
| P-LOSTLINK | Patient closed browser / lost token page | Find token again with phone number + clinic (shows tokens only for that phone, masked) |
| P-PRIVACY | Others must not see patients' names | Public pages show only token numbers; names visible only to staff; token links are unguessable |
| P-ALERTS | Wants to wait at home/nearby | Alerts at "leave now" (based on own travel time), at N ahead (default 10, 3), "you're next", "called now" |
| P-OFFLINE | Patient phone has bad internet | Page shows "last updated 2 min ago" honestly; reconnects automatically; notifications still arrive when online |
| P-NOTIFYOFF | Patient blocked notifications | Page still updates live; banner suggests keeping the page open |

### 4a. Come back with report (Indian clinics: tests are done at an outside lab)

| ID | Case | What the system does |
|---|---|---|
| P-REPORTPASS-GIVE | Doctor asks for tests at an outside lab | "Come back with report" ends the consult and gives a pass for the same doctor, valid N days (default 7); patient told; paper pass printed for patients without phone |
| P-REPORTPASS-USE | Reports ready next day / within the week | Patient taps "I have my reports", picks a sitting; joins as a short "Showing reports" visit after N waiting patients (default 2), not at the back |
| P-REPORTPASS-SAME | Reports ready in the same sitting | Pass works in the current sitting too |
| P-REPORTPASS-ONCE | Using the pass twice | Refused — one pass, one return visit |
| P-REPORTPASS-CANCEL | Report visit cancelled (by patient or clinic) / sitting cancelled | Pass becomes usable again; carried to next sitting → pass follows the new token |
| P-REPORTPASS-DOCTOR | Tries another doctor | Refused — pass is for the doctor who asked for the tests (reception can still transfer) |
| P-REPORTPASS-EXPIRY | Pass about to end / ended | Reminder one day before; afterwards a normal token is needed |
| P-REPORTPASS-LEAVE | Doctor on leave during the pass | Days the doctor had no sitting are added back |
| P-REPORTPASS-DESK | Patient without phone arrives with reports | Reception searches by name / last digits and adds them in one tap |
| P-REPORTPASS-FULL | Day's tokens are full | Report visits are still allowed (they are short) |
| P-REPORTPASS-NOREPORTTYPE | Clinic has no "Showing reports" visit type | Created automatically (3 min, quick) |
| P-TRAVEL-LONG | Patient lives far (village / other town) | Travel time can be typed (hours + minutes, up to 5 h) for the "leave now" alert |

## 5. Reception / clinic operation cases

| ID | Case | What the system does |
|---|---|---|
| R-CALL | Call next | Next patient by rule (order, priority, slots, parked returns); TV + sound + patient phone |
| R-RECALL | Patient didn't hear | "Call again" (re-announce) |
| R-SKIP | Patient not present when called | Skip → P-LATE rules |
| R-UNDO | Wrong button pressed | Undo the last action (within 2 min) |
| R-REORDER | Manual change of order | Drag/move with a reason; patients see their new place, never silently |
| R-DONE | Consultation finished | "Done" (or automatically when next is called) — duration recorded for estimates |
| R-PAUSE | Queue paused | Same as D-BREAK |
| R-MULTIDESK | Two receptionists / doctor + receptionist both press buttons | Every action is checked against the current state; the second conflicting press gets "already called by X" |
| R-OFFLINE | Clinic internet drops | Desk keeps working: Call next, walk-ins, Done, Not here… are saved on the device ("N actions waiting for the internet") and sent in order when the connection returns. Each action has an id, so one that did reach the server is not done twice. Undo is never saved for later. Walk-ins added offline get their token number once sent (write the name on paper meanwhile) |
| R-KEYS | Reception at a PC | Keyboard: Space/N call next, R call again, D done, X not here, U undo, W walk-in, P report pass, ? help |
| R-PHONE | Reception runs the desk from a phone | Call next and + walk-in pinned at the bottom of the screen |
| R-CABIN | Doctor wants a simple screen in the cabin | Doctor's screen: patient with me, big "Next patient", next 4 names, report pass / test / break / away buttons. Doctor logins open it by default |
| R-PASSWORD | Staff / admin change their own password | Change-password window from the name chip; all their devices are logged out afterwards |
| R-ENDDAY | End of session | Leftover waiting → carried to next session with priority / cancelled (setting); summary shown |
| R-RESET | Token numbers | Restart at 1 every session (or every day — setting); numbers never repeat within a session |
| R-STAFF | Staff accounts | Owner adds receptionists/doctors with roles; each action logged with who did it |
| R-PRINT | Paper token for walk-ins | Simple printable token slip (number, doctor, QR to track live) |

### 5a. Privacy and accessibility

| ID | Case | What the system does |
|---|---|---|
| PRIV-ERASE | Personal data kept too long (India DPDP Act 2023) | Names, phone numbers, notes, patient messages and alert subscriptions are erased N days after the visit (default 90, clinic can set 30–730). Times and outcomes stay, so reports and wait estimates keep working |
| PRIV-ACTIVE | Token still in a queue | Never erased |
| A-LARGETEXT | Elderly patient can't read small text | "Aa" button in the top bar makes everything ~18% bigger, remembered on the device |
| S-NEAR | "Which clinic is nearest?" | "Clinics near me" sorts by distance using the phone's location (asked only when tapped, not stored) |

## 6. Wait-time estimate cases

| ID | Case | What the system does |
|---|---|---|
| W-BASIC | Normal | Sum of expected durations of patients ahead, using this doctor's own past durations per visit type |
| W-ELAPSED | Current patient already inside for 12 min | Remaining time of current consult = expected − elapsed (never negative; long consults raise the estimate) |
| W-NODATA | New doctor, no history | Clinic's stated average per visit type; switches to real data after ~20 consults |
| W-NOTSTARTED | Doctor not arrived | Counted from expected start (or new ETA if late) |
| W-BREAK | Break | Adds remaining break time |
| W-NOSHOW | Some booked patients won't come | Expected no-show share (from history) reduces the estimate |
| W-RANGE | Uncertainty | Shown as a range (e.g. 25–40 min), not a fake exact minute |
| W-UNKNOWN | Doctor on emergency / no status | "Can't estimate right now" + reason |
| W-SLOT | Slot mode | Estimate = slot time + current delay of the doctor |
| W-SHARED | 2 doctors on one queue | Divided by number of active doctors |
| W-ACCURACY | Is it trustworthy? | Every served visit stores (estimate at join, actual wait) → reports show accuracy; public page shows "estimates usually within ±X min" |

## 7. Clinic owner / admin cases

| ID | Case |
|---|---|
| A-SIGNUP | Clinic registers (name, address, map location, phone, type, doctors, timings) |
| A-VERIFY | Platform admin approves before clinic is publicly listed (stops fake clinics) |
| A-SETTINGS | Queue mode, token limit, remote share, grace time, move-back places, priority rules, alert thresholds |
| A-REPORTS | Patients per day/hour, average wait, consult time per doctor, no-shows, cancellations, estimate accuracy, busiest hours |
| A-AUDIT | Who did what and when |
| A-DISPLAY | TV screen link (no login, shows tokens only) |

## 8. Patient-side discovery

| ID | Case |
|---|---|
| S-SEARCH | Find clinic by name / area / speciality / doctor |
| S-STATUS | Before travelling: doctor in / late / absent, tokens left, current wait — on one card |
| S-BEST | "When is it least crowded?" from history (e.g. "usually short after 12:00") |

## 9. Scope

- **Nothing paid.** Every part is free to run: no SMS, no payment gateway.
- **Phone number checks (OTP)** are built but switched off, because SMS costs money. In test mode the code is shown on screen.
- **No fees** are handled. The fee stays at the desk.
- **Clinics register themselves**, and the platform admin approves them before they are public.
- **No patient login:** a name and a phone number. The phone remembers the tokens, and a lost page is found by phone number.
- Out of scope: payments, prescriptions, medical records, video consultation. English only.

The technical choices and the reasons for them are in the [project report](../REPORT.md#6-what-is-used-and-why).
