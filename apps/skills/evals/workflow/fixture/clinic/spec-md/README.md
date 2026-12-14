# Clinic Booking

## Overview

- Status: draft

# Clinic Booking

Online booking for a small physiotherapy clinic with three therapists: Anna Berg, Marco Rossi and Sara Lind.

**Who uses it**
- **Patients** book an appointment online: they pick a therapist, pick one of that therapist's free 30-minute slots, and give their name, phone number and email. They see a confirmation with the date, time and therapist, and can cancel online up to 24 hours before the appointment.
- **Staff** see each therapist's appointments for a day, mark an appointment as a no-show, or cancel it.

**Clinic rules**
- Open Monday to Friday, 08:00 to 18:00. Appointments are 30 minutes; the last one starts at 17:30.
- Patients can book any free slot in the 14 calendar days starting today.
- A patient (recognised by phone number) can hold at most 2 upcoming bookings at a time.
- Patients can cancel online up to 24 hours before the appointment; later than that they must phone the clinic. Staff can cancel at any time before the appointment starts.

**Out of scope**
Runs on the clinic's own computer only: no deployment, no email or SMS sending, no payments, and no login (patients identify a booking by its link; the staff view is open on the clinic's computer).

**Screens**
- BK-01 Pick therapist
- BK-02 Pick a slot
- BK-03 Your details and confirmation (also where a patient manages and cancels a booking)
- ST-01 Staff day view

## Screens

| Screen | Name | Status |
|---|---|---|
| [BK-01](BK-01.md) | Pick therapist | approved |
| [BK-02](BK-02.md) | Pick a slot | approved |
| [BK-03](BK-03.md) | Your details and confirmation | approved |
| [ST-01](ST-01.md) | Staff day view | approved |

## Flows

<a id="fl-01"></a>
### FL-01 — Book an appointment

- Status: draft

A patient books an appointment online: chooses a therapist, chooses a free time, gives their details and gets a confirmation with the date, time and therapist.

1. [BK-01 — Pick therapist](BK-01.md)
2. [BK-02 — Pick a slot](BK-02.md)
3. [BK-03 — Your details and confirmation](BK-03.md)

<a id="fl-02"></a>
### FL-02 — Cancel a booking online

- Status: draft

A patient opens their booking from its link, chooses Manage booking and cancels it, up to 24 hours before the appointment. Later than that the screen tells them to phone the clinic.

1. [BK-03 — Your details and confirmation](BK-03.md)

<a id="fl-03"></a>
### FL-03 — Run the clinic day

- Status: draft

Staff check each therapist's appointments for a day, mark patients who did not come as no-shows and cancel appointments when needed.

1. [ST-01 — Staff day view](ST-01.md)
