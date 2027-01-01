/**
 * Découpe au fil de l'eau un tableau JSON de premier niveau (`[{…},{…},…]`) en lots d'objets,
 * sans jamais garder le document entier : la liste des films d'un compte Xtream fait des
 * dizaines de Mo, que ni la mémoire d'une TV ni son cœur en JavaScript ne tiennent d'un bloc.
 * Chaque lot est rendu sous forme de texte JSON d'un tableau, prêt pour le cœur.
 */
export class JsonArraySplitter {
  private depth = 0;
  private inString = false;
  private escaped = false;
  private started = false;
  private current: string[] = [];
  private batch: string[] = [];
  private start = -1;

  constructor(
    private readonly onBatch: (json: string) => void,
    private readonly size = 400,
  ) {}

  /** Ajoute un morceau de texte. */
  push(text: string) {
    let from = this.start >= 0 ? 0 : -1;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (c === 92 /* \ */) this.escaped = true;
        else if (c === 34 /* " */) this.inString = false;
        continue;
      }
      if (c === 34) {
        this.inString = true;
      } else if (c === 91 /* [ */ || c === 123 /* { */) {
        if (!this.started) {
          // Crochet ouvrant du tableau de premier niveau.
          if (c === 91) {
            this.started = true;
            continue;
          }
        }
        if (this.depth === 0) (from = i), (this.start = 0);
        this.depth++;
      } else if (c === 93 /* ] */ || c === 125 /* } */) {
        if (this.depth === 0) continue;
        this.depth--;
        if (this.depth === 0) {
          this.current.push(text.slice(from, i + 1));
          this.batch.push(this.current.join(""));
          this.current = [];
          this.start = -1;
          from = -1;
          if (this.batch.length >= this.size) this.flush();
        }
      }
    }
    // Objet commencé dans ce morceau : sa première partie est gardée.
    if (this.start >= 0 && from >= 0) this.current.push(text.slice(from));
  }

  /** Rend le dernier lot incomplet. */
  flush() {
    if (!this.batch.length) return;
    const json = "[" + this.batch.join(",") + "]";
    this.batch = [];
    this.onBatch(json);
  }
}

/**
 * Lit une réponse JSON (tableau) par lots de `size` objets ; `onBatch` peut être asynchrone
 * (les lots suivants attendent). Sans flux lisible, la réponse est lue d'un bloc puis découpée.
 */
export async function readJsonArray(r: Response, onBatch: (json: string) => Promise<void> | void, size = 400): Promise<void> {
  const queue: string[] = [];
  const splitter = new JsonArraySplitter((json) => queue.push(json), size);
  const drain = async () => {
    while (queue.length) await onBatch(queue.shift()!);
  };
  const reader = r.body && typeof r.body.getReader === "function" ? r.body.getReader() : null;
  if (!reader || typeof TextDecoder === "undefined") {
    splitter.push(await r.text());
    splitter.flush();
    await drain();
    return;
  }
  const decoder = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done || !value) break;
    splitter.push(decoder.decode(value, { stream: true }));
    await drain();
  }
  splitter.push(decoder.decode());
  splitter.flush();
  await drain();
}

/**
 * Même découpage, depuis une source de texte qui rend ses morceaux un à un (requête native de
 * la TV) : `feed` appelle `onText` pour chaque morceau et attend son traitement.
 */
export async function readJsonText(feed: (onText: (text: string) => Promise<void>) => Promise<void>, onBatch: (json: string) => Promise<void> | void, size = 400): Promise<void> {
  const queue: string[] = [];
  const splitter = new JsonArraySplitter((json) => queue.push(json), size);
  const drain = async () => {
    while (queue.length) await onBatch(queue.shift()!);
  };
  await feed(async (text) => {
    splitter.push(text);
    await drain();
  });
  splitter.flush();
  await drain();
}
