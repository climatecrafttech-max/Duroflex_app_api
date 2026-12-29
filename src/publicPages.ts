const pageStyle = `
  :root { color-scheme: light; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #292b2d; background: #f5f0ed; }
  body { max-width: 760px; margin: 0 auto; padding: 36px 22px 64px; line-height: 1.65; }
  h1, h2 { line-height: 1.2; color: #292b2d; }
  h1 { margin-bottom: 8px; font-size: 2rem; }
  h2 { margin-top: 30px; font-size: 1.2rem; }
  p, li { font-size: 1rem; }
  a { color: #a51f32; }
  .muted { color: #62666a; }
`;

function htmlPage(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="index,follow"><title>${title}</title><style>${pageStyle}</style></head><body>${body}</body></html>`;
}

export const privacyPolicyPage = htmlPage(
  'Duroflex Recliner App Privacy Policy',
  `<main>
    <h1>Duroflex Recliner App Privacy Policy</h1>
    <p class="muted">Updated 29 December 2026</p>
    <p>This policy explains what information the Duroflex Recliner app processes, why it is used, where it is stored, when it is shared, and how you can make a privacy request. It does not cover the separate manufacturing QR workbench or recliner hardware.</p>
    <p>Privacy contact: <a href="mailto:climatecrafttech@gmail.com">climatecrafttech@gmail.com</a>. This is a temporary contact address.</p>
    <h2>Information the app processes</h2>
    <p>Account information includes your email address, account creation and consent records, and sign-in session records. Sign-in uses a short-lived one-time code sent to your email. Codes are stored by the account service only as keyed hashes.</p>
    <p>Personal profile information includes your name and any age, gender, height, weight, and comfort areas you choose to provide. These fields are optional and used for comfort personalisation and profile restoration. The app does not ask for a medical diagnosis.</p>
    <p>Recliner connection information includes the recliner identifier, the name and room label you choose, advertised Bluetooth name, BLE service and characteristic identifiers, and an optional Bluetooth address supplied by a QR profile.</p>
    <p>When your phone is connected to a saved recliner, controller status may be sent to the account service. It can include temperature target, heating or cooling outputs, safety and connection state, timer state, and leg-rest state. This data is stored separately from your personal profile and describes the controller, not a medical assessment of you.</p>
    <p>The service also processes one-time-code request timestamps and keyed hashes of email addresses and source IP addresses for rate limiting. The camera reads setup or invite QR codes on your phone; camera images are not uploaded by the app.</p>
    <h2>How information is used and shared</h2>
    <p>Information is used to send one-time email codes, create and protect accounts, verify access to an account email, sync and restore profiles and saved recliners, connect to and control a recliner over Bluetooth, display controller status, and create and claim household invitations. A third-party email delivery provider processes your email address and the sign-in message to deliver the code. The app has no app-configured advertising or analytics SDK.</p>
    <p>When account sync is used, information is sent over HTTPS to the Duroflex account API and stored in its account database. Third-party hosting, database, and email delivery providers process information to operate the service. The app does not sell personal information. Information may also be disclosed when you choose to share an invite or when disclosure is required by law.</p>
    <h2>QR codes, Bluetooth, and household sharing</h2>
    <p>A setup QR code is read on the phone to obtain a recliner connection profile. The profile is saved in the app and sent to the account service when account sync runs. Bluetooth is used between your phone and recliner; the hardware does not connect directly to the account API.</p>
    <p>A household invite stores selected recliner profiles. Its code is stored as a hash, expires after seven days, and can be claimed once by another signed-in account. Anyone with the code or QR before it is claimed may be able to claim it. Claiming copies the selected profiles to that account and does not share your personal profile or keep the accounts in ongoing sync.</p>
    <h2>Storage, retention, and security</h2>
    <p>On the phone, personal profile and account credentials use operating-system secure storage. Saved recliner profiles are kept in app local storage. When account sync is used, account, profile, recliner, and controller records are stored in the service database while the account is active unless you delete them. Controller events currently have no automatic age-based deletion schedule. Provider backups or operational logs may follow separate retention periods.</p>
    <p>Account deletion removes the account and linked profile, recliner, session, and controller records from the primary service database. The service stores one-time codes and refresh tokens as keyed hashes, limits each code to five attempts, and expires codes after ten minutes. No internet service can guarantee absolute security.</p>
    <h2>Your choices and privacy requests</h2>
    <p>You can edit your profile and recliner labels, remove a saved recliner, export account data where supported, or delete your account in Settings. To request account and associated data deletion without the app, visit <a href="/account-deletion">the account deletion page</a>. You can also email <a href="mailto:climatecrafttech@gmail.com">climatecrafttech@gmail.com</a> from your account address to request access, correction, erasure, or raise a grievance. Do not send a one-time code or access token.</p>
    <h2>Children and age</h2>
    <p>The app accepts users of any age. A person under 18 should involve a parent or lawful guardian. The app does not verify a guardian’s identity, age, or consent. Do not provide a child’s information unless a parent or lawful guardian has authorised its use.</p>
  </main>`,
);

export const accountDeletionPage = htmlPage(
  'Delete a Duroflex Recliner App Account',
  `<main>
    <h1>Delete your Duroflex Recliner app account</h1>
    <p>You can delete your account in the app under <strong>Settings → Account</strong>. If you have uninstalled the app or cannot access it, request deletion by email using the link below.</p>
    <p><a href="mailto:climatecrafttech@gmail.com?subject=Duroflex%20Recliner%20account%20deletion&body=Please%20delete%20my%20Duroflex%20Recliner%20app%20account%20and%20associated%20data.%0A%0AAccount%20email%3A%20">Request account and data deletion</a></p>
    <p>Send the request from the email address used for your account and include the account email address. We may ask for reasonable information to confirm that we are responding to the account holder. Do not send a sign-in code or access token.</p>
    <p>Deletion removes the account and linked personal profile, saved recliners, sessions, and controller status records from the primary service database. Provider backups or operational logs may follow separate retention periods.</p>
    <p>Read the <a href="/privacy">Duroflex Recliner App Privacy Policy</a> for more about data handling and retention.</p>
    <p>Privacy contact: <a href="mailto:climatecrafttech@gmail.com">climatecrafttech@gmail.com</a>.</p>
  </main>`,
);
