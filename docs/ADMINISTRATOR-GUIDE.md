# Administrator guide

## Access levels

- **Developer:** one account above the Super Administrators. It can do everything they can and sees new features first, under **New Features**, until it presses **Release to everyone**. Only the main Super Administrator adds it (Accounts > **Add Developer**) and resets its password when it is forgotten. No Super Administrator can remove it; only the owner of the hosting account can, with `REMOVE_DEVELOPER` (see CLOUD.md). It signs in with the name Developer. Corrections of errors and changes of the database reach everybody at once.
- **Delete an account:** Staff Management > profile > **Delete account** (Super Administrators, with password, reason and the Employee ID typed). Everything of the person goes; a copy of the attendance and leave stays in the table `DeletedAccount`, and the ID is not suggested again. For people who worked at the school use Deactivate, then Archive.
- **Super Administrator:** at most two people, full control. The first one is the **main Super Administrator**. Only that person adds and removes the other one: Accounts > Create account > Access level, or "Make Super Admin" / "Remove Super Admin" on a profile. Removing takes effect at once and keeps all records. Nobody can remove the main one or reset that password on the website; that is done on the server computer.
- **School Administration:** made on the website, or on the server with `CREATE-ADMIN.cmd` or `create-admin --id --name` (then for all departments). Sees only the departments you choose, and does only what you allow.
- **Employee:** own information only.

Nobody can approve their own leave or correction. The other administrator must do it. The same holds for devices, with one exception: a Super Administrator may use two devices, for example a computer and a phone, and approves the second one personally on the first, after entering the password. A third device takes the place of the older one of the same kind. A lost one is removed from the other with **Revoke**.

## Everyday tasks

**Add an employee.** Staff Management > Add employee. Use the real full name: the person signs in with it, or with the Employee ID. If two people have the same name, both must use the ID. School Administration can also create accounts for ordinary staff.

**Open any account (Super Administrator).** Profile > **Open account**, then confirm with your own password. You see the portal exactly as that person does. A gold bar stays on every page; **Back to my account** ends it. You can look at everything but change nothing: attendance, leave and passwords stay the person's own. The employee is notified and the audit log records your name. The other Super Administrator's account cannot be opened. To sign in for someone who forgot the password, reset it instead.

**Passwords.** Type the password yourself or let the server make one. The person is not asked to change it; they can do so on My Profile.

**Accounts (Super Administrator).** All accounts in one list. **Show passwords** asks for your own password and code, then shows the passwords of all staff accounts; every look is in the audit log. Passwords set before this version show as "Not saved" until they are changed. Super Administrators' own passwords are never shown.

**New login detected.** When someone signs in on a new phone or computer, a notice appears on every page of a Super Administrator. Ask the person for the code, then **Approve** or **Reject**. The old device keeps working until you approve; then it is signed out at once and the new one is signed in by itself.

**Old password known.** Under **Forgot password?** a person enters the old password and a new one twice. It works at once, without an approval, on any device. Signing in on a new device still needs one.

**Forgot password.** The person chooses a new password on the sign-in page and tells you the code. The same kind of notice appears: compare the code, then Approve. You can also set a password yourself on the Accounts page. A Super Administrator who forgot the own password uses ADMIN-TOOLS, option 3 (`recover-account`).

**Grace time.** Shift Management > **Grace time** sets the minutes after the start that still count as on time, for every shift at once or each one apart, from tomorrow or from today. Whoever has already checked in keeps the result of that moment. The part **Each person** sets the minutes for one person alone; the same field is on **Add employee** and under **Edit** on the profile. Empty means as the shift. A person with an own grace time keeps it when the shift changes.

**Absent after a certain time.** Departments > **Edit** > **Absent after**. A later check-in is still recorded with its time, but the day counts as absent.

**First day of attendance.** Settings > Attendance > *Attendance counts from*. Before it nobody is absent, and a day with a check-in is a plain working day without deduction.

**Salary month.** It runs from the 26th to the 25th and is named after the month it ends in (Settings > Attendance > first day; 1 is the calendar month). Reports > **Payroll** shows one row for each employee; its Excel file has a second sheet with every day. *Days to deduct* = absent + absent for late + half days / 2 + unpaid leave. Days without a check-out are listed but not deducted.

**Late arrivals become absent days.** Settings > Attendance. Three in one salary month count as one absent day; 0 switches it off. Half days and absent days are not counted again. The monthly and the department report show **Absent for late** and **Total absent**. The day itself keeps the status Late.

**Leave of each person.** Leave Management > **Each person**: days left, total, used and waiting for every leave type, who is on leave today, and an Excel file.

**Leave in proportion.** Leave Management > Leave by department > the box under the number of days. Whoever joins during the year gets one twelfth for each month from joining to December.

**Friday.** Under the check-in and check-out time of a person, a department or a shift, switch on **Different times on Friday**. Late, grace time and check-out then follow the Friday times. A person with own times has an own Friday too and does not take over the Friday of the department.

**Half day after a certain time.** Departments > **Edit** > **Half day after**. Whoever checks in after that time gets a half day, even when the person stays until the end. Exactly that minute still counts as late only. Empty switches it off. Days already recorded do not change. Leaving with too few working hours is a half day as before.

**Change or delete attendance.** Press **Edit** beside a person under Live Attendance (choose the date above the list), or open a day under Attendance History and press **Edit times**. The present times are filled in; change them, give a reason and save. Late, early and half day are worked out again. To delete one, a Super Administrator opens it under Attendance History (or on the employee's profile) and presses **Delete attendance**, then enters a reason and the password. The day becomes empty. If it is today, the employee can check in again; otherwise it no longer counts in reports. The employee is told. A copy with who, when and why stays under Attendance Corrections > **Deleted** and in the audit log; it cannot be removed. Limits: the last 90 days, never your own attendance, and days that come from a leave or a holiday are changed there.

**One device, one account.** A computer or phone that is registered for one person refuses every other account at once, without sending you a request. The security log shows who tried it and whose device it is. To give the device to somebody else, first revoke it for the earlier person. The rule can be turned off in System Settings > Security, for example for a shared office computer, or on the school server when a Wi-Fi extender makes several phones look like one. In the cloud the server recognizes the browser, not the computer: another browser, a private window or cleared browser data look like a new device and come to you as a request with a code. Reject what you do not know.

**One phone for each account (MAC address).** When a phone is registered, the server saves its Wi-Fi hardware (MAC) address. Sign-in, check-in and check-out work only when the phone key, the MAC address and the approval all match. A refused attempt appears in the security log with both addresses, and administrators are notified.
- A phone keeps the same MAC address on one Wi-Fi unless the Wi-Fi was forgotten, the phone was reset, or its private address was set to rotate. Then the person signs in as usual and a **New address** notice appears with Approve and Reject. Compare the code first. Approve saves the new address; the old one stays under Device Management > Activity, and attendance, leave and all other records are not touched. After Reject the old address stays valid. The same buttons are in the security log entry while a request waits.
- System Settings > Security > "What must match the registered phone" also offers MAC **and** IP address. Choose it only if the router reserves a fixed IP address for every phone.
- Shut out yourself? On the server: `accept-address --id MES-0001`, or `address-check --mode OFF` (on Windows: ADMIN-TOOLS, options 8 and 9).

**Excel.** Super Administrators and School Administration can download, each only what their permissions let them see. Staff, live attendance, history, corrections, leave, devices, the security log and every report have an **Excel** button. Employees see their own attendance on the screen only, and the server refuses them files too. Dates, times and hours are real Excel values, so they can be sorted, filtered and added up.

**Add many employees.** Employees > Import. Download the Excel template, fill one row for each person, check the file, then import. CSV works too. If any row is wrong, nothing is saved. Departments and designations must exist first.

**Approve a device.** Device requests. Have the employee in front of you holding the device. Approve only if the code on their screen matches yours. This check is what stops one person registering for another.

**Replace a lost or changed phone.** Confirm who the person is. Devices > Replace. The old phone stops working at once. The employee signs in on the new phone and you approve it.

**Leave of each department.** Under Leave > Leave by department, "All departments" holds the general yearly days. Choose a department to give it other days, or to take a leave type away from it. A change also applies to this year's allocations, except those you set for one person and those where more days are already used. Requests can be shown for one department.

**Times and departments while creating an account.** The form has a check-in and a check-out time and "+ New department". Without a change, the times of the department or the school apply. Changed times count from today; earlier days keep the old ones.

**Phones open directly.** An employee's registered phone opens the portal without the password for 30 days; change it in System Settings > Security (0 = always ask). Lost phone: Device Management > Revoke, at once.

**Authenticator code.** A Super Administrator enters it once when setting up a device. Afterwards the name or ID and the password are enough on that device, also for confirming sensitive actions. So choose a strong password and never share it.

**Leave and corrections.** Approve or reject under Leave and Corrections. Rejecting needs a reason. The original attendance record is always kept; open any record to see its history.

**Super Admin phone with the password only.** Settings > Security. Off at first. When it is on, a new phone of a Super Administrator needs no approval and no code. It takes the place of the earlier phone, never of a computer. Every such sign-in is in the security log. Whoever learns the password can then open everything, so use a long one.

**Forgotten password.** Open the profile > Reset password. Nobody can see an existing password.

**Someone leaves.** Profile > Deactivate, later Archive. Sign-in and device end at once. All attendance history stays.

## Shifts

Add a shift, then assign it to all staff, a department or one employee. Without a shift nobody can check in.

- To change hours, use **Change rules** and pick the date the new hours start. Past attendance does not change.
- For Ramadan, add a Ramadan shift and assign it as **Temporary** with start and end dates. Normal hours return by themselves.
- Temporary comes before regular; one employee before a department; a department before all staff.

## How the status of a day is decided

| Status | Rule, in this order |
|---|---|
| No check-out | Checked in, but no check-out before the closing time |
| Half day | Worked less than the half-day limit |
| Early departure | Left before the shift end (beyond the allowance), or worked less than the minimum |
| Late | Checked in after the grace period |
| Present | None of the above |
| Holiday, Weekly off, On leave, Absent | No check-in, depending on the calendar and approved leave |

Late and early minutes are always recorded, even when another status is shown. Someone who was late and also left early appears in both reports.

Days are closed automatically once the check-out time has passed. If the server was off, missed days are closed when it starts again.

## Giving an administration account more permissions

Open the person's profile > Access. Choose **School Administration**, their departments and the extra permissions. To give a permission to all administration staff, use Roles and permissions. Accounts, networks, settings and backups are reserved for Super Administrators and cannot be given to others.

## Changing a Super Administrator

The main Super Administrator does it on the website (profile > Remove Super Admin). To replace the main one, on the server: `sudo ./deploy/msms remove-super-admin --id MES-0001`. The other Super Administrator then becomes the main one; `create-super-admin` makes a new one.

## Look at these every day

The dashboard shows late arrivals, pending requests, blocked sign-ins, the server clock and the last backup. A red **Check** label needs action.
