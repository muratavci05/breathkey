import { wordList, type LanguagePack } from "../core/language.ts";

export const tr: LanguagePack = {
  code: "tr",
  locale: "tr-TR",
  // All 29 letters of the Turkish alphabet by frequency. "i" and "ı" are two different letters.
  letterRows: ["aeinrlı", "dkmuyts", "boüşzgç", "hğvcöpf", "j.,?"],
  keys: {
    suggestions: "Öneriler",
    controls: "Kontroller",
    space: "␣ Boşluk",
    delete: "⌫ Sil",
    speak: "🔊 Oku",
    clear: "Temizle",
    rest: "Dinlen",
    questionDismiss: "Taslağıma dön",
  },
  fixedCase: {},
  starterPhrases: [
    "Suya ihtiyacım var",
    "Lütfen bakıcımı çağırın",
    "Rahatım, teşekkür ederim",
    "Lütfen pozisyonumu değiştirin",
  ],
  vocabulary: wordList(
    "ben sen o biz siz onlar bu şu bir ve ile ama de da mi mı mu mü değil evet hayır lütfen teşekkürler teşekkür ederim merhaba günaydın iyi akşamlar geceler hoşça kal tamam peki çok az daha biraz fazla hiç hep bazen şimdi sonra hemen yarın bugün dün akşam gece sabah öğle hafta ay yıl saat zaman burada orada içeride dışarıda yukarı aşağı sol sağ ileri geri yakın uzak birlikte yalnız hepsi her şey kimse ihtiyacım istiyorum istemiyorum lazım var yok getir ver al yardım yardımcı çağır ara gel bekle dur devam tekrar anlıyorum anlamadım biliyorum düşünüyorum söyle sor soru cevap su çay kahve süt meyve ekmek yemek kahvaltı açım susadım acıktım yorgunum uykum uyumak dinlenmek rahat rahatsız ağrı ağrım baş sırt karın göğüs kol bacak el ayak boğaz diş ilaç hap doktor hemşire bakıcı hastane ev oda yatak sandalye yastık battaniye pencere kapı ışık lamba tuvalet banyo duş soğuk sıcak serin hava nefes ateş hasta sağlıklı iyiyim kötüyüm güzel pozisyon değiştir çevir otur yat kalk yüksek alçak ses sessiz müzik televizyon radyo telefon mesaj mektup kitap gazete okumak yazmak konuşmak aç kapat aile eş karım kocam oğlum kızım kardeşim anne baba torun arkadaş ziyaret çocuk sevgi seviyorum üzgün mutlu kızgın korku endişe özür pardon",
    "tr-TR",
  ),
};
