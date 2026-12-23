// A key the game looks things up by: an asset, an animation, a map, a switch.
// Such a "line" is no text the player reads, and a translated key breaks the
// lookup: the game no longer finds what it names. One game's extraction took
// 3,374 of them (`img_2046`, `stat_DEF`, `lamp_07`) from its database tables,
// and the translator gave 662 back as "[system] img_2046". Words joined by
// underscores, with no space: what a programmer names, never a sentence. So
// are a word in camelCase (`doorX`, `roomSceneID`: 917 lines of one game's
// tables, none of them on any screen) and a name that opens with a dot
// (`.globalsave`, the ending of a file). Any other single word is left to the
// extraction's own judgement: `x10` may be on the screen. A camelCase key
// opens with two letters or more, as all 917 do: one small letter before the
// capital is a unit or a brand the player reads (`dB`, `mAh`, `iPhone`).
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+$/;
const CAMEL_CASE = /^[a-z][a-z0-9]+[A-Z][A-Za-z0-9]*$/;
const DOT_NAME = /^\.[A-Za-z][A-Za-z0-9_]*$/;

// A file path is such a key too: another game's tables held 6,000 of them
// (`data/picture/door_img_2045/img_2046`), queued for translation. A slash
// alone is no path (`Lift/Drop`, `DD/MM/20YY`): it takes a file extension, or
// two slashes and the digits or underscores of an asset's name.
const PATH = /^[A-Za-z0-9_.#-]+(?:\/[A-Za-z0-9_.#-]+)+$/;
/** A file's ending has a letter (`.ttf`, `.mp3`): all digits, `.71` of "3.14/2.71" is a number's. */
const FILE_EXTENSION = /\.(?![0-9]+$)[A-Za-z0-9]{2,4}$/;
const isPath = (text: string): boolean =>
  PATH.test(text) &&
  (FILE_EXTENSION.test(text) ||
    (text.split('/').length > 2 && /[a-z]/.test(text) && /[0-9_]/.test(text)));

/** Whether a line's source is a key the game looks things up by, such as `img_2046` or a file's path. */
export const isIdentifier = (source: string): boolean => {
  const text = source.trim();
  return IDENTIFIER.test(text) || CAMEL_CASE.test(text) || DOT_NAME.test(text) || isPath(text);
};
