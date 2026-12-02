import type { UiLanguage } from './settings.ts';

/** One version of the app and what it brought, in every interface language. */
export interface Release {
  version: string;
  changes: Record<UiLanguage, string[]>;
}

/**
 * What changed in each version, newest first; shown when the version on
 * the home screen is clicked. Add an entry with every version bump: a test
 * checks the first one matches package.json.
 */
export const CHANGELOG: Release[] = [
  {
    version: '0.1.1',
    changes: {
      en: [
        'Rezzo can tell you when a newer version is out. It asks first, and if you say yes it checks GitHub once a day when it starts.',
        'A newer version downloads and installs from the home screen. Only what changed is downloaded, and your projects and settings stay.',
        'Suggested clips: a language model on your own computer reads the transcript and suggests parts that could stand alone as a clip, each with a title. It is downloaded the first time (2.7 GB) and runs on the graphics card, or more slowly on the processor if there is no suitable card.',
        "Suggestions are shown as cards and as marks on the episode strip. A card selects its words in the transcript or makes the clip in one click, and a suggestion you dismiss doesn't come back.",
      ],
      sh: [
        'Rezzo može da ti javi kad izađe nova verzija. Prvo pita, a ako kažeš da, jednom dnevno, kad se pokrene, proveri na GitHubu.',
        'Nova verzija se preuzima i instalira sa početnog ekrana. Preuzima se samo ono što se promenilo, a projekti i podešavanja ostaju.',
        'Predlozi klipova: jezički model na tvom računaru pročita transkript i predloži delove koji bi mogli da stoje sami kao klip, svaki sa naslovom. Preuzima se prvi put (2,7 GB) i radi na grafičkoj kartici, ili sporije na procesoru ako odgovarajuće kartice nema.',
        'Predlozi se vide kao kartice i kao oznake na traci epizode. Sa kartice se jednim klikom izaberu reči u transkriptu ili napravi klip, a predlog koji odbaciš se ne vraća.',
      ],
    },
  },
  {
    version: '0.1.0',
    changes: {
      en: [
        'Transcription with a time for every word, always in Latin script.',
        'Words Whisper writes ijekavian for ekavian speech turned back to ekavian, with a choice for each person.',
        'Clips made by selecting words in the transcript, framed on one person, two stacked, or the whole picture.',
        'Word-by-word captions with styles and your own fonts.',
        'Layers over the picture: images, videos with green screen, Lottie animations and effects.',
        'Sound effects and music: a library of free effects or your own files, sounds that go with a layer coming in or going out, even loudness, and music that gets quieter while someone talks.',
        'Voices told apart, and the camera following whoever is talking.',
        'Pauses and words cut out of a clip.',
        'Export at 1080×1920 on the graphics card, with no watermark.',
        'A cover for each clip: a frame or your own picture, a title, the people cut out in front of it, effects and templates.',
      ],
      sh: [
        'Transkripcija sa vremenom svake reči, uvek na latinici.',
        'Reči koje Whisper napiše ijekavski za ekavski govor vraćaju se u ekavicu, uz izbor za svaku osobu.',
        'Klipovi se prave izborom reči u transkriptu, sa kadrom na jednoj osobi, dve jednu iznad druge ili celom slikom.',
        'Titlovi reč po reč, sa stilovima i tvojim fontovima.',
        'Slojevi preko slike: slike, video sa zelenim platnom, Lottie animacije i efekti.',
        'Zvučni efekti i muzika: biblioteka slobodnih efekata ili tvoji fajlovi, zvuk uz ulaz i izlaz sloja, ujednačena glasnoća i muzika koja se utiša dok neko priča.',
        'Glasovi se razlikuju, a kadar prati onoga ko priča.',
        'Izbacivanje pauza i reči iz klipa.',
        'Izvoz u 1080×1920 preko grafičke kartice, bez watermarka.',
        'Naslovna slika za svaki klip: kadar ili tvoja slika, naslov, ljudi izdvojeni ispred njega, efekti i šabloni.',
      ],
    },
  },
];
