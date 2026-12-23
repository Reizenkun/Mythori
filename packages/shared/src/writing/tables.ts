// What a language is written with, per script (ISO 15924) and, where a
// language adds letters or quotes its own way, per language. Data only;
// index.ts resolves a language tag against it.

export type LineWrap = 'spaces' | 'anywhere' | 'words';

export interface ScriptTable {
  /** The script's base letters: those most languages written in it share. */
  letters: string;
  /** Punctuation its typography writes besides the quotes: dashes, ellipsis, its own marks. */
  punctuation: string;
  /** Outer and inner quotes, each as the opening and the closing mark. */
  quotes: [string, string];
  /** Average advance of a letter in em, for a width estimate without a font file. */
  em: number;
  wrap: LineWrap;
  /** The mark that ends a statement; absent, a full stop (.); empty, the writing ends a sentence with no mark. */
  fullStop?: string;
  /** Absent, a comma (,). */
  comma?: string;
}

/** What a language does its own way, beyond its letters and quotes. A language the tables do not know does none of it. */
export interface LanguageRules {
  /** ?.. and !..: an ellipsis after a question or exclamation mark takes two dots. */
  twoDotsAfterMark?: boolean;
  /** ?! where both marks end a sentence, never !?. */
  questionFirst?: boolean;
  /** A space before ; : ! ? and inside « ». */
  spacedPunctuation?: boolean;
  /** A model's refusal of the work, written in the language: a regular expression, matched ignoring case. */
  refusal?: string;
  /** A model's note to the reader, written in the language: a regular expression, matched ignoring case. */
  note?: string;
  /** Particles the language joins to a word with a hyphen, which a word in Latin letters never takes. */
  particles?: string[];
}

export interface LanguageTable extends LanguageRules {
  /** Letters the language adds to its script's base letters. */
  letters?: string;
  punctuation?: string;
  quotes?: [string, string];
  /** The full stop and the comma, where the language writes others than its script. */
  fullStop?: string;
  comma?: string;
}

const LATIN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
// Letters every Cyrillic alphabet shares; Russian, Ukrainian and the rest add their own.
const CYRILLIC = 'АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЬЮЯабвгдежзийклмнопрстуфхцчшщьюя';
const HIRAGANA =
  'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをんがぎぐげござじずぜぞだぢづでどばびぶべぼぱぴぷぺぽぁぃぅぇぉっゃゅょ';
const KATAKANA =
  'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲンガギグゲゴザジズゼゾダヂヅデドバビブベボパピプペポァィゥェォッャュョヴー';
// Frequent characters, written the way each standard writes them: a Japanese
// face often lacks the simplified forms (这们说), a Simplified Chinese one the traditional.
const SIMPLIFIED =
  '的一是不了人我在有他这中大来上个国到说们为子和你地出道也时年得就那要下以生会自着去之过家学对可她里后小么心多天而能好都然没日于起还发成事只作当想看文无开手十用主行方又如前所本见经头面公同三已老从动两长知民样现分将外但身些与高意进把法此实回二理美点月明其种声全工己话儿者向情部正名定女问力机给等几很业最间新什打便位因重被走电四第门相次东';
const TRADITIONAL =
  '的一是不了人我在有他這中大來上個國到說們為子和你地出道也時年得就那要下以生會自著去之過家學對可她裡後小麼心多天而能好都然沒日於起還發成事只作當想看文無開手十用主行方又如前所本見經頭面公同三已老從動兩長知民樣現分將外但身些與高意進把法此實回二理美點月明其種聲全工己話兒者向情部正名定女問力機給等幾很業最間新什打便位因重被走電四第門相次東';
const KANJI = '日本人大中小上下今何私彼女子行見言思来時間方生前後手気分自事年学会話先心';
const HANGUL =
  '가각간갈감갑강개거건걸것게겠겨결경계고공과관광교구국군굴권귀그근글금기길김까깨꼭꽃나날남내너널넣네녀년노놀누는늘니다단달담당대더던데도독돌동되된될두뒤드든들등디따때떠또라람랑래러럼렇레려력로록론료루류르를름리린림마막만많말맞매머먹면명모목몰못무문물미민바박반받발방배백버번벌법보본부분불비빠사산살삼상새생서석선설성세소속손수순술스습시식신실심싶아안않알앞애야약양어언얼엄업없었에여역연열영예오온올와완왜외요용우운울원월위유으은을음의이인일임입있자작잘잠장재저전점정제조좀종좋주죽준중지진질집짜째쪽차참찾처천철청체초최추축치친카커코크타터토트파퍼편평포표프피하학한할함합항해했행향허현형호화확환회후히';

/** The Latin table by its own name: a tag no script can be found for is written with it. */
export const LATIN_TABLE: ScriptTable = {
  letters: LATIN,
  punctuation: '—…',
  quotes: ['“”', '‘’'],
  em: 0.52,
  wrap: 'spaces',
};

export const SCRIPTS: Record<string, ScriptTable> = {
  Latn: LATIN_TABLE,
  Cyrl: { letters: CYRILLIC, punctuation: '—…', quotes: ['«»', '„“'], em: 0.58, wrap: 'spaces' },
  Grek: {
    letters: 'ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩΆΈΉΊΌΎΏΪΫαβγδεζηθικλμνξοπρσςτυφχψωάέήίόύώϊϋΐΰ',
    punctuation: '—…',
    quotes: ['«»', '“”'],
    em: 0.55,
    wrap: 'spaces',
  },
  Hans: {
    letters: SIMPLIFIED,
    punctuation: '，。、；：？！（）《》【】—…',
    quotes: ['“”', '‘’'],
    em: 1,
    wrap: 'anywhere',
    fullStop: '。',
    comma: '，',
  },
  Hant: {
    letters: TRADITIONAL,
    punctuation: '，。、；：？！（）《》〈〉—…',
    quotes: ['「」', '『』'],
    em: 1,
    wrap: 'anywhere',
    fullStop: '。',
    comma: '，',
  },
  // The full-width tilde, as Shift_JIS stores the wave dash.
  Jpan: {
    letters: HIRAGANA + KATAKANA + KANJI,
    punctuation: '、。（）？！…―・～',
    quotes: ['「」', '『』'],
    em: 1,
    wrap: 'anywhere',
    fullStop: '。',
    comma: '、',
  },
  // Korean puts spaces between words, so a line breaks between them.
  Kore: { letters: HANGUL, punctuation: '…—', quotes: ['“”', '‘’'], em: 1, wrap: 'spaces' },
  Arab: {
    letters: 'ابتثجحخدذرزسشصضطظعغفقكلمنهويءآأؤإئةى',
    punctuation: '،؛؟—…',
    quotes: ['«»', '“”'],
    em: 0.5,
    wrap: 'spaces',
    comma: '،',
  },
  Hebr: {
    letters: 'אבגדהוזחטיכךלמםנןסעפףצץקרשת',
    punctuation: '־׳״—…',
    quotes: ['""', "''"],
    em: 0.55,
    wrap: 'spaces',
  },
  // Thai writes no spaces between words: a line breaks at the words a dictionary finds.
  Thai: {
    letters: 'กขฃคฅฆงจฉชซฌญฎฏฐฑฒณดตถทธนบปผฝพฟภมยรลวศษสหฬอฮะัาำิีึืุูเแโใไ็่้๊๋์ๆฯ',
    punctuation: '…—',
    quotes: ['“”', '‘’'],
    em: 0.55,
    wrap: 'words',
    fullStop: '',
  },
  Deva: {
    letters: 'अआइईउऊऋएऐओऔकखगघङचछजझञटठडढणतथदधनपफबभमयरलवशषसहािीुूृेैोौंःँ्',
    punctuation: '।॥—…',
    quotes: ['“”', '‘’'],
    em: 0.6,
    wrap: 'spaces',
    fullStop: '।',
  },
  Armn: {
    letters: 'ԱԲԳԴԵԶԷԸԹԺԻԼԽԾԿՀՁՂՃՄՅՆՇՈՉՊՋՌՍՎՏՐՑՒՓՔՕՖաբգդեզէըթժիլխծկհձղճմյնշոչպջռսվտրցւփքօֆև',
    punctuation: '։՝՞՛—…',
    quotes: ['«»', '“”'],
    em: 0.55,
    wrap: 'spaces',
    fullStop: '։',
  },
  // Modern Georgian is written in Mkhedruli only; the older alphabets are rare in fonts.
  Geor: {
    letters: 'აბგდევზთიკლმნოპჟრსტუფქღყშჩცძწჭხჯჰ',
    punctuation: '—…',
    quotes: ['„“', '‘’'],
    em: 0.6,
    wrap: 'spaces',
  },
  Laoo: {
    letters: 'ກຂຄງຈຊຍດຕຖທນບປຜຝພຟມຢຣລວສຫອຮະັາຳິີຶືຸູົຼຽເແໂໃໄ່້໊໋ໆ',
    punctuation: '…—',
    quotes: ['“”', '‘’'],
    em: 0.55,
    wrap: 'words',
    fullStop: '',
  },
  Mymr: {
    letters: 'ကခဂဃငစဆဇဈဉညဋဌဍဎဏတထဒဓနပဖဗဘမယရလဝသဟဠအဣဤဥဦဧဩဪါာိီုူေဲံ့း်ျြွှ',
    punctuation: '၊။',
    quotes: ['“”', '‘’'],
    em: 0.6,
    wrap: 'words',
    fullStop: '။',
    comma: '၊',
  },
};

/** Scripts without spaces between words; a line breaks at the words a dictionary finds. */
export const DICTIONARY_SCRIPTS = new Set(['Thai', 'Laoo', 'Khmr', 'Mymr']);

/**
 * The Unicode scripts of a writing system whose ISO 15924 code names a mix:
 * Japanese writes kanji and both kana. Korean today writes hangul alone, so a
 * hanja in a Korean translation is left over from a Chinese or Japanese original.
 * Every other code is a Unicode script itself.
 */
export const SCRIPT_MIXES: Record<string, string[]> = {
  Jpan: ['Hani', 'Hira', 'Kana'],
  Kore: ['Hang'],
  Hans: ['Hani'],
  Hant: ['Hani'],
};

/**
 * Indic scripts share one block layout: nasal signs at offsets 0x01 to 0x03,
 * vowels and consonants from 0x05 to 0x39, vowel signs and the virama from
 * 0x3e to 0x4d. Their letters
 * are taken from there, which leaves out the late, rare additions at the
 * block's edges.
 */
export const INDIC_BLOCKS: Record<string, number> = {
  Beng: 0x980,
  Guru: 0xa00,
  Gujr: 0xa80,
  Orya: 0xb00,
  Taml: 0xb80,
  Telu: 0xc00,
  Knda: 0xc80,
  Mlym: 0xd00,
};

const VIETNAMESE =
  'ĂÂĐÊÔƠƯăâđêôơưÀÁẢÃẠẰẮẲẴẶẦẤẨẪẬÈÉẺẼẸỀẾỂỄỆÌÍỈĨỊÒÓỎÕỌỒỐỔỖỘỜỚỞỠỢÙÚỦŨỤỪỨỬỮỰỲÝỶỸỴàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ';
const RUSSIAN_LETTERS = 'ЁЪЫЭёъыэ';
// East Slavic punctuation: «Правда?..», «Стой!..», «Что?!».
const EAST_SLAVIC: LanguageRules = { twoDotsAfterMark: true, questionFirst: true };
const RUSSIAN: LanguageTable = {
  ...EAST_SLAVIC,
  letters: RUSSIAN_LETTERS,
  // «Извините, но я не могу пойти» and «я не могу помочь тебе» are ordinary dialogue: only a refusal of the work counts, as in English.
  refusal: String.raw`(?<!\p{L})я\s+не\s+могу\s+(?:перевести|переводить|продолжить\s+перевод|предоставить\s+перевод|выполнить\s+(?:этот|эту|ваш|вашу|данный|данную)\s+(?:запрос|просьбу)|помочь\s+с\s+(?:этим|этой|таким|такой|данным|данной|вашим|вашей)\s+(?:запросом|просьбой|переводом))|(?<!\p{L})как\s+(?:ии|искусственный\s+интеллект|языковая\s+модель)(?!\p{L})`,
  note: String.raw`\(см\.\s+(?:выше|ниже)\)|\(строка\s+\d+|переведено\s+выше|нумерации\s+запроса`,
  // A foreign word left half translated: «jakim-то».
  particles: ['то', 'либо', 'нибудь'],
};

/** Per script, what each language adds: its own letters, the quotes its typography writes and its own rules. */
export const LANGUAGES: Record<string, Record<string, LanguageTable>> = {
  Latn: {
    // In a translation into English, «I'm sorry» and «I can't» are ordinary dialogue: only a refusal of the work counts.
    en: {
      refusal: String.raw`\bas an AI\b|\bI(?: can(?:'|’)?t| cannot|(?:'|’)m unable to| am unable to) (?:translate|assist|help with|provide|comply)\b`,
    },
    de: { letters: 'ÄÖÜäöüß', quotes: ['„“', '‚‘'] },
    fr: {
      letters: 'ÀÂÆÇÈÉÊËÎÏÔŒÙÛÜŸàâæçèéêëîïôœùûüÿ',
      quotes: ['«»', '“”'],
      spacedPunctuation: true,
    },
    es: { letters: 'ÁÉÍÑÓÚÜáéíñóúü', punctuation: '¡¿', quotes: ['«»', '“”'] },
    pt: { letters: 'ÀÁÂÃÇÉÊÍÓÔÕÚàáâãçéêíóôõú' },
    it: { letters: 'ÀÈÉÌÍÒÓÙÚàèéìíòóùú', quotes: ['«»', '“”'] },
    ca: { letters: 'ÀÇÈÉÍÏÒÓÚÜàçèéíïòóúü', quotes: ['«»', '“”'] },
    nl: { letters: 'ÉËÏÓÖÜéëïóöü' },
    pl: { letters: 'ĄĆĘŁŃÓŚŹŻąćęłńóśźż', quotes: ['„”', '«»'] },
    cs: { letters: 'ÁČĎÉĚÍŇÓŘŠŤÚŮÝŽáčďéěíňóřšťúůýž', quotes: ['„“', '‚‘'] },
    sk: { letters: 'ÁÄČĎÉÍĹĽŇÓÔŔŠŤÚÝŽáäčďéíĺľňóôŕšťúýž', quotes: ['„“', '‚‘'] },
    hu: { letters: 'ÁÉÍÓÖŐÚÜŰáéíóöőúüű', quotes: ['„”', '»«'] },
    ro: { letters: 'ĂÂÎȘȚăâîșț', quotes: ['„”', '«»'] },
    hr: { letters: 'ČĆĐŠŽčćđšž', quotes: ['„”', '‘’'] },
    bs: { letters: 'ČĆĐŠŽčćđšž', quotes: ['„”', '‘’'] },
    sr: { letters: 'ČĆĐŠŽčćđšž', quotes: ['„”', '‘’'] },
    sl: { letters: 'ČŠŽčšž', quotes: ['„“', '‚‘'] },
    lt: { letters: 'ĄČĘĖĮŠŲŪŽąčęėįšųūž', quotes: ['„“', '‚‘'] },
    lv: { letters: 'ĀČĒĢĪĶĻŅŠŪŽāčēģīķļņšūž', quotes: ['«»', '„“'] },
    et: { letters: 'ÄÕÖÜŠŽäõöüšž', quotes: ['„“', '‚‘'] },
    fi: { letters: 'ÄÖäö', quotes: ['””', '’’'] },
    sv: { letters: 'ÅÄÖåäö', quotes: ['””', '’’'] },
    da: { letters: 'ÆØÅæøå', quotes: ['»«', '›‹'] },
    nb: { letters: 'ÆØÅæøå', quotes: ['«»', '‘’'] },
    nn: { letters: 'ÆØÅæøå', quotes: ['«»', '‘’'] },
    no: { letters: 'ÆØÅæøå', quotes: ['«»', '‘’'] },
    is: { letters: 'ÁÐÉÍÓÚÝÞÆÖáðéíóúýþæö', quotes: ['„“', '‚‘'] },
    tr: { letters: 'ÇĞİÖŞÜçğıöşü' },
    az: { letters: 'ÇƏĞİÖŞÜçəğıöşü' },
    vi: { letters: VIETNAMESE },
    eo: { letters: 'ĈĜĤĴŜŬĉĝĥĵŝŭ' },
  },
  Cyrl: {
    ru: RUSSIAN,
    uk: { ...EAST_SLAVIC, letters: 'ҐЄІЇґєії', punctuation: '’' },
    be: { ...EAST_SLAVIC, letters: 'ЁІЎЫЭёіўыэ', punctuation: '’' },
    bg: { letters: 'Ъъ' },
    sr: { letters: 'ЂЈЉЊЋЏђјљњћџ', quotes: ['„“', '‘’'] },
    mk: { letters: 'ЃЅЈЉЊЌЏѓѕјљњќџ', quotes: ['„“', '‘’'] },
    kk: { letters: 'ӘҒҚҢӨҰҮҺІЁЪЫЭәғқңөұүһіёъыэ' },
    ky: { letters: 'ҢӨҮЁЪЫЭңөүёъыэ' },
    mn: { letters: 'ӨҮЁЪЫЭөүёъыэ' },
    tg: { letters: 'ҒӢҚӮҲҶЁЪЭғӣқӯҳҷёъэ' },
    tt: { letters: 'ӘҖҢӨҮҺЁЪЫЭәҗңөүһёъыэ' },
  },
  Arab: {
    fa: { letters: 'پچژگکی', punctuation: '٪' },
    ur: { letters: 'ٹڈڑںھہۃےۓپچژگکی', punctuation: '۔', fullStop: '۔' },
  },
};

/** The main language of each script above that has no entry of its own, Indic and Khmer included. */
export const SCRIPT_LANGUAGES = [
  'zh-Hans',
  'zh-Hant',
  'ja',
  'ko',
  'el',
  'ar',
  'he',
  'th',
  'hi',
  'hy',
  'ka',
  'lo',
  'my',
  'km',
  'bn',
  'pa',
  'gu',
  'or',
  'ta',
  'te',
  'kn',
  'ml',
];

/** A Cyrillic language the table does not know gets the Russian letters, the most common set, and none of Russian's rules. */
export const SCRIPT_DEFAULTS: Record<string, LanguageTable> = {
  Cyrl: { letters: RUSSIAN_LETTERS },
};
