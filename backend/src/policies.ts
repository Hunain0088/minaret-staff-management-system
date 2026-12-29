/** First drafts. They are shown as "Draft" until a Super Administrator approves them on behalf of the school. */
export const POLICIES = [
  { slug: 'privacy', title: 'Privacy Policy', body: `## What this system records
Your name, Employee ID, contact details, designation, department, joining date, photograph (if provided), shift, attendance times, leave requests and correction requests.

## Device and network checks
When you sign in or mark attendance, the system checks that you are using your registered device and that the device is connected to the school network. It records the device name you chose, the browser and operating system type, the network (IP) address used, and the hardware (MAC) address of the device on the school Wi-Fi.

## What this system does not do
- It does not read your contacts, messages, photographs or other information on your phone.
- It does not track your location.
- It does not ask for, receive or store your fingerprint, face or device PIN. Your browser keeps a key that shows it is the approved device.

## Who can see your information
You can see your own records. Authorized administration staff can see the records they need for their duties. Super Administrators can see all staff records. Every correction, approval and administrative change is logged.

## How long records are kept
Attendance and leave records are kept as part of your employment record. Security logs, audit logs and notifications are removed after the retention periods set by the school.

## Questions and corrections
Contact administration to ask about your information or to have a mistake corrected.` },
  { slug: 'attendance', title: 'Attendance Policy', body: `## Marking attendance
Check in when you arrive and check out when you leave, on your own registered device, while connected to the school network. The time recorded is always the time of the school server.

## Late arrival and early departure
Each shift has a start time, an end time and a grace period. Arriving after the grace period is recorded as late. Leaving before the shift ends is recorded as an early departure. Working less than the half-day threshold is recorded as a half day.

## Missing check-out
If you do not check out before the closing time of your shift, the day is recorded as a missing check-out. Submit a correction request.

## Corrections
Correction requests need a reason and are decided by an authorized administrator. The original record is always kept.

## Marking attendance for someone else
Marking attendance for another person, or allowing someone to mark yours, is not permitted.` },
  { slug: 'account-security', title: 'Account Security Policy', body: `## Your password
Choose a password you do not use anywhere else. Super Administrators can see the password of a staff account; each look is recorded. Do not write it down where others can see it, and do not share it with colleagues.

## Your session
Sign out when you finish on a computer others can reach. Only one session can be active at a time, and it ends after a period without activity.

## Failed sign-ins
Repeated wrong passwords lock the account for a short time.

## Report problems
Tell administration at once if you receive a notice about a sign-in you do not recognize, or if you lose your device.` },
  { slug: 'device-registration', title: 'Device Registration Policy', body: `## One person, one device
Each employee registers one device. Attendance can only be marked from that device.

## Registering
When you sign in on a new device, it shows a verification code. Tell it to a Super Administrator. When the request is approved, you are signed in on that device and your old device is signed out.

## Protecting your device
Keep a screen lock on your device. Do not add another person's fingerprint or face to it, and do not tell anyone its PIN.

## Changing or losing a device
Tell administration immediately. The old device is disabled, and the new one must be approved before it can be used.` },
  { slug: 'acceptable-use', title: 'Acceptable Usage Policy', body: `## Permitted use
This system is for the staff administration of Minaret Education System. Use it only for your own work duties.

## Not permitted
- Using another person's account or device.
- Trying to reach records or functions you are not authorized for.
- Trying to bypass the device, network or time checks.
- Copying or sharing staff information without authorization.

## Monitoring
Sign-ins, blocked attempts and administrative actions are logged. Misuse may lead to action under the school's staff rules.` },
];
