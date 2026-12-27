import { wordList, type LanguagePack } from "../core/language.ts";

export const de: LanguagePack = {
  code: "de",
  locale: "de-DE",
  // 26 letters plus ä ö ü ß, by frequency in German text; punctuation with the rarest letters.
  letterRows: ["enisrat", "dhulcgm", "obwfkzp", "vüäößjy", "xq.,?"],
  keys: {
    suggestions: "Vorschläge",
    controls: "Steuerung",
    space: "␣ Leerzeichen",
    delete: "⌫ Löschen",
    speak: "🔊 Sprechen",
    clear: "Leeren",
    rest: "Pause",
    questionDismiss: "Zurück zu meinem Entwurf",
  },
  fixedCase: {},
  // Formal address ("Sie"): the natural register toward carers, nurses and doctors.
  starterPhrases: [
    "Ich brauche Wasser",
    "Bitte rufen Sie meine Pflegekraft",
    "Mir geht es gut, danke",
    "Bitte ändern Sie meine Position",
  ],
  // German nouns are written with a capital letter, so they are stored that way.
  vocabulary: wordList(
    "ich du er sie es wir ihr ist sind war bin bist habe hat haben hatte wird werden kann können muss müssen will wollen möchte möchten soll darf der die das den dem des ein eine einen einem und oder aber auch nicht kein keine nein ja bitte danke gern gerne hallo tschüss mit ohne für auf in an zu von aus bei nach über unter vor hinter neben zwischen durch gegen um bis als wie wenn weil dass ob dann noch schon nur sehr viel wenig mehr weniger immer nie manchmal oft jetzt gleich später bald heute gestern Morgen Abend Nacht Tag Woche Monat Jahr Uhr Zeit hier da dort drinnen draußen oben unten links rechts vorne hinten nah weit weg zusammen allein alle alles etwas nichts jemand niemand brauche braucht hätte geben gib bring bringen holen helfen Hilfe rufen anrufen kommen komm gehen warten Moment stopp weiter nochmal wiederholen verstehen weiß wissen denke glaube sagen sag fragen Frage Antwort Wasser Tee Kaffee Saft Milch Essen Frühstück Mittagessen Abendessen Hunger Durst hungrig durstig trinken essen schlafen müde Ruhe ausruhen Schmerz Schmerzen Kopf Rücken Bauch Brust Arm Bein Hand Fuß Hals Zahn Tablette Medikament Medizin Arzt Ärztin Pfleger Pflegerin Schwester Pflegekraft Krankenhaus Zuhause Haus Wohnung Zimmer Bett Stuhl Kissen Decke Fenster Tür Licht Lampe Toilette Bad Dusche waschen Zähne kalt warm heiß frisch kühl Luft Atem atmen Luftnot schwitzen Fieber krank gesund gut besser schlecht schlimmer schlimm schön bequem unbequem Position ändern drehen setzen legen liegen sitzen stehen aufstehen höher niedriger tiefer lauter leiser Musik Fernseher Radio Telefon Handy Nachricht Brief Buch Zeitung lesen schreiben sprechen anmachen ausmachen öffnen schließen Familie Frau Mann Sohn Tochter Bruder Mutter Vater Enkel Freund Freundin Besuch Kind Kinder Liebe traurig froh glücklich wütend Angst Sorge Sorgen Entschuldigung Verzeihung",
    "de-DE",
  ),
};
