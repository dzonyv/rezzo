import { CHANGELOG } from '../shared/changelog.ts';
import { websiteUrl } from '../shared/website.ts';

// SignPath Foundation asks for a link to the code signing policy on every release page.
const signingPolicy = `[Code signing policy](${websiteUrl('en/potpisivanje/')})`;
const signingPolicySh = `[Code signing policy](${websiteUrl('potpisivanje/')})`;

export interface InstallerFacts {
  /** The installer's file name, as attached to the release. */
  installer: string;
  /** Whether it's code-signed. Until it is, SmartScreen warns about it and the text says what to do. */
  signed: boolean;
}

/**
 * The text of a GitHub release, in English and then Serbian: what the
 * version brought, from the changelog, and how to install it.
 *
 * What to do about SmartScreen is spelled out in Serbian only: in English
 * it's in the README, which the English part links to, so there's one
 * English copy to keep up to date. Once the installer is signed, neither
 * part mentions SmartScreen.
 *
 * 0.1.0 had no way to install an update, so the notes of every 0.1.x
 * release tell its users to run the installer by hand once; later versions
 * update from the home screen. From 0.2.0 on the notes leave that out.
 *
 * The checksum is in SHA256SUMS.txt next to the installer, not here: a
 * rebuild replaces that file but leaves this text as it was.
 *
 * Both parts end with a link to the code signing policy.
 */
/** Whether a release's notes tell people on 0.1.0, which has no updater, to install it by hand. */
export const mentionsManualUpdate = (version: string): boolean => version.startsWith('0.1.');

export function releaseNotes(version: string, { installer, signed }: InstallerFacts): string {
  const release = CHANGELOG.find((r) => r.version === version);
  if (!release) throw new Error(`No changelog entry for ${version}: add one to src/shared/changelog.ts`);
  const list = (lines: string[]) => lines.map((line) => `- ${line}`).join('\n');
  const unsigned = (text: string) => (signed ? [] : [text, '']);
  const manual = (text: string) => (mentionsManualUpdate(version) ? [text, ''] : []);
  return [
    '## What it brings',
    '',
    list(release.changes.en),
    '',
    '## Installing',
    '',
    `Download \`${installer}\` and run it. It installs for your user and doesn't need administrator rights. \`SHA256SUMS.txt\` has its SHA-256, to check the download by.`,
    '',
    ...manual(
      "Rezzo 0.1.1 and newer download and install the next version from the home screen, once the check for new versions is on. 0.1.0 can't, so if you have it, download this installer and run it by hand this once. It installs over 0.1.0 and keeps your projects and settings.",
    ),
    ...unsigned("The installer isn't signed yet, so Windows SmartScreen warns you the first time. The [README](https://github.com/dzonyv/rezzo#download) says what to click."),
    signingPolicy,
    '',
    '## Šta donosi',
    '',
    list(release.changes.sh),
    '',
    '## Instalacija',
    '',
    `Preuzmi \`${installer}\` i pokreni ga. Instalira se samo za tvog korisnika i ne traži administratorska prava. U \`SHA256SUMS.txt\` je njegov SHA-256, za proveru preuzetog fajla.`,
    '',
    ...manual(
      'Od verzije 0.1.1 Rezzo sam preuzima i instalira novu verziju sa početnog ekrana, kad je uključena provera novih verzija. Verzija 0.1.0 to ne može, pa ako je imaš, ovaj put ručno preuzmi instalater i pokreni ga. Instalira se preko 0.1.0, a projekti i podešavanja ostaju.',
    ),
    // The dialog's buttons are named in the language Windows is set to, so they're described, with the English names.
    ...unsigned(
      'Instalater još nije potpisan, pa Windows SmartScreen prvi put upozori na njega. Klikni na link ispod teksta upozorenja („More info” na engleskom Windowsu), pa na dugme koje se pojavi dole desno („Run anyway”).',
    ),
    signingPolicySh,
  ].join('\n');
}
