interface Fill {
  stageFolder: string;
  scriptFolder: string;
  programFile: string;
  /** The staged files, with forward slashes. */
  paths: readonly string[];
}

const PLACEHOLDER = '{{';
/** The setup's languages, as the settings name them. */
const LANGUAGES = ['English', 'Russian', 'SimpChinese', 'Korean'];

/**
 * The repository's template with the lines this package reads filled in. This is not the bundler's
 * rendering: the other values of the settings are left out with their lines. The true script is read
 * when a setup file is built.
 */
export function filledTemplate(templateText: string, fill: Fill): string[] {
  const { stageFolder, scriptFolder, programFile } = fill;
  const places = fill.paths.map((path) => path.replaceAll('/', '\\'));
  const filled = new Map([
    [
      'File /a "/oname={{this.[1]}}" "{{no-escape @key}}"',
      places.map((place) => `File /a "/oname=${place}" "${stageFolder}\\${place}"`),
    ],
    // The bundler renders the two backslashes as one.
    ['Delete "$INSTDIR\\\\{{this.[1]}}"', places.map((place) => `Delete "$INSTDIR\\${place}"`)],
    ['!define INSTALLMODE "{{install_mode}}"', ['!define INSTALLMODE "currentUser"']],
    ['!define ALLOWDOWNGRADES "{{allow_downgrades}}"', ['!define ALLOWDOWNGRADES "false"']],
    [
      '!define MAINBINARYSRCPATH "{{main_binary_path}}"',
      [`!define MAINBINARYSRCPATH "${programFile}"`],
    ],
    [
      '!define DISPLAYLANGUAGESELECTOR "{{display_language_selector}}"',
      ['!define DISPLAYLANGUAGESELECTOR "false"'],
    ],
    [
      '!insertmacro MUI_LANGUAGE "{{this}}"',
      LANGUAGES.map((name) => `!insertmacro MUI_LANGUAGE "${name}"`),
    ],
    ['!include "{{this}}"', LANGUAGES.map((name) => `!include "${scriptFolder}\\${name}.nsh"`)],
  ]);
  const templateLines = templateText.split('\n');
  for (const form of filled.keys()) {
    const count = templateLines.filter((line) => line.trim() === form).length;
    if (count !== 1) {
      throw new Error(`the template holds the line ${form} ${count} times, not once`);
    }
  }
  return templateLines.flatMap((line) => {
    if (!line.includes(PLACEHOLDER)) {
      return [line];
    }
    return filled.get(line.trim()) ?? [];
  });
}
