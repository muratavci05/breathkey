import { wordList, type LanguagePack } from "../core/language.ts";

export const en: LanguagePack = {
  code: "en",
  locale: "en-US",
  letterRows: ["etaoins", "rhldcum", "fpgwybv", "kxjqz.,?"],
  keys: {
    suggestions: "Suggestions",
    controls: "Controls",
    space: "␣ Space",
    delete: "⌫ Delete",
    speak: "🔊 Speak",
    clear: "Clear",
    rest: "Rest",
    questionDismiss: "Back to my draft",
  },
  fixedCase: { i: "I" },
  starterPhrases: [
    "I need water",
    "Please call my caregiver",
    "I am comfortable, thank you",
    "Please adjust my position",
  ],
  /** Common English words, most frequent first, with a bias toward everyday needs. Local only. */
  vocabulary: wordList(
    "the be to of and a in that have i it for not on with he as you do at this but his by from they we say her she or an will my one all would there their what so up out if about who get which go me when make can like time no just him know take people into year your good some could them see other than then now look only come its over think also back after use two how our work first well way even new want because any these give day most us is are was were been has had did does said made came went going called need help water food bathroom pain tired cold hot warm hungry thirsty sleep rest sit stand lie turn light dark loud quiet music television radio window door blanket pillow medicine doctor nurse family wife husband son daughter brother sister friend please thank thanks yes sorry hello goodbye morning afternoon evening night today tomorrow yesterday home hospital room bed chair outside inside open close more less again stop wait ready okay fine happy sad angry afraid love miss feel feeling better worse comfortable uncomfortable position adjust move higher lower left right up down read write call phone message tell ask answer question understand remember forget always never sometimes very much many little big small long short early late soon later where why who whom whose while before during between under above through against without within along around behind beside near far here away together alone anyone someone everyone nothing something everything tonight weekend week month",
    "en-US",
  ),
};
