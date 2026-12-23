import { holdsName, renameIn } from '@mythori/shared/validate/name-forms.ts';
import type { CardName, GlossaryTerm } from '../../types/card-names.ts';

// The glossary as a translator's prompt gets it. A character's name is the
// card's, which a person edits: a term for the bare name gives way to the
// card, and a phrase built on the name takes the card's form. In one
// game the glossary wrote a name otherwise than its card, alone and in phrases;
// the translator got both, and of the 266 lines with that name 228 came out as
// the glossary wrote it, 33 as the card did.

const LETTER = /\p{L}/u;

/** What games call the player's character, in the languages they are written in. */
const PLAYER_WORDS =
  /^(player|protagonist|hero|heroine|mc|主人公|プレイヤー|プレーヤー|主角|玩家|주인공|플레이어|игрок|протагонист|герой|героиня|spieler|protagonist(?:in)?|joueur|joueuse|protagoniste|jugador|jugadora|protagonista|giocatore|giocatrice|gracz|jogador|jogadora|oyuncu|ผู้เล่น)$/iu;
/** A token the game fills with the player's name: `<player>`, `[name]`, `{hero}`, `%name%`, `$PLAYER`, `\\n[1]`. */
const NAME_TOKEN = /^(?:<[^<>]+>|\[[^[\]]+\]|\{[^{}]+\}|%[^%\s]+%|\$\w+|\\\w+\[\d+\])$/u;

const WORD_SCRIPT = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Mark}\d\s'’.-]+$/u;

/**
 * Whether `text` names `name`. In a script with spaces only as a whole word:
 * `Rin` is not in `During`. In one without, anywhere.
 */
export function names(text: string, name: string): boolean {
  if (!WORD_SCRIPT.test(name)) return text.includes(name);
  let at = text.indexOf(name);
  while (at >= 0) {
    const edges = `${text[at - 1] ?? ' '}${text[at + name.length] ?? ' '}`;
    if (!/[\p{L}\p{N}]/u.test(edges)) return true;
    at = text.indexOf(name, at + 1);
  }
  return false;
}

/** The player's own card: by its id, or by the token the game fills with the player's name. */
export function isPlayer(card: { id: string; aliases: readonly string[] }): boolean {
  return (
    PLAYER_WORDS.test(card.id) || [card.id, ...card.aliases].some((name) => NAME_TOKEN.test(name))
  );
}

/** A character whose name the translation keeps: one with a name in the target language. The player's token is the game's, no name. */
export function cardNameOf(character: {
  id: string;
  aliases: readonly string[];
  nameTarget: string | null;
}): CardName | null {
  const name = character.nameTarget?.trim() ?? '';
  const isName = LETTER.test(name) && LETTER.test(character.id) && !isPlayer(character);
  return isName ? { id: character.id, name } : null;
}

/** The other names the glossary gives a character: a term for the bare name that writes another, and the forms a person forbade. */
export function rivalsOf(card: CardName, terms: readonly GlossaryTerm[]): string[] {
  const rivals = new Set<string>();
  for (const term of terms) {
    if (term.source.trim() !== card.id) continue;
    for (const form of [term.target, ...term.forbidden]) {
      const rival = form.trim();
      if (rival && !holdsName(rival, card.name)) rivals.add(rival);
    }
  }
  return [...rivals];
}

/**
 * A term beside one card: for the bare name, the card's; built on it, with the card's form for another name; null when another name stays in it.
 * `others` are the other characters' names, which stay.
 */
function besideCard<T extends GlossaryTerm>(
  term: T,
  card: CardName,
  rivals: string[],
  others: string[],
): T | null {
  if (term.source.trim() === card.id) return { ...term, target: card.name };
  let target = term.target;
  for (const rival of rivals) target = renameIn(target, rival, card.name, others);
  // The card's own name is one a word may be nearer to: «Минамико» holds «Минами», and «дом Минамико» was left out.
  const keepsRival = rivals.some((rival) => holdsName(target, rival, [...others, card.name]));
  if (keepsRival) return null;
  return target === term.target ? term : { ...term, target };
}

/**
 * The terms as the prompts give them: in every term that names a character,
 * the name is the card's; a phrase in which another name stays is left out;
 * the others are as stored.
 */
export function withCardNames<T extends GlossaryTerm>(
  terms: readonly T[],
  cards: readonly CardName[],
): T[] {
  const named = cards.map((card) => ({
    card,
    rivals: rivalsOf(card, terms),
    others: cards.filter((other) => other !== card).map((other) => other.name),
  }));
  const out: T[] = [];
  for (const term of terms) {
    let next: T | null = term;
    for (const { card, rivals, others } of named) {
      if (next && names(term.source, card.id)) next = besideCard(next, card, rivals, others);
    }
    if (next) out.push(next);
  }
  return out;
}
