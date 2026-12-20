//! Classification d'âge : normalise les systèmes de notation courants en un âge minimal,
//! et repère les chaînes/groupes explicitement destinés aux adultes.

/// Convertit une notation (« -12 », « PEGI 16 », « FSK 18 », « TV-MA », « PG-13 », « 16+ »…) en âge minimal.
pub fn age_from_rating(raw: &str) -> Option<u8> {
    let r = raw.trim().to_uppercase();
    let named = match r.as_str() {
        "TV-Y" | "G" | "U" | "TP" | "TOUS PUBLICS" | "ALL" | "AL" => Some(0),
        "TV-Y7" | "TV-Y7-FV" => Some(7),
        "TV-G" => Some(0),
        "TV-PG" | "PG" => Some(10),
        "TV-14" => Some(14),
        "PG-13" => Some(13),
        "R" => Some(17),
        "TV-MA" | "NC-17" | "X" | "XXX" | "ADULT" => Some(18),
        "12A" => Some(12),
        _ => None,
    };
    if named.is_some() {
        return named;
    }
    // Premier nombre plausible dans la chaîne (« -12 », « PEGI 16 », « FSK16 », « 18+ »).
    let digits: String = r
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(|c| c.is_ascii_digit())
        .collect();
    digits.parse::<u8>().ok().filter(|a| *a <= 21)
}

/// Mots qui, isolés, désignent un contenu pour adultes (comparés mot à mot, sans accents).
fn adult_word(w: &str) -> bool {
    matches!(
        w,
        // Mentions génériques, en plusieurs langues.
        "xxx" | "nsfw" | "porn" | "porno" | "pornographic" | "pornografia" | "pornographie" | "hentai" | "erotic" | "erotica" | "erotique"
            | "erotiques" | "erotik" | "erotico" | "erotici" | "eroticos" | "erotyka" | "erotisch" | "sexy" | "adult" | "adults" | "adulte"
            | "adultes" | "adulto" | "adultos" | "adulti" | "adulta" | "erwachsene" | "volwassenen" | "18+" | "+18" | "x-rated" | "softcore"
            | "hardcore"
            // Marques de chaînes pour adultes.
            | "playboy" | "hustler" | "brazzers" | "dorcel" | "penthouse" | "babestation" | "redlight" | "pinkx" | "colmax" | "xtsy" | "vivid"
    )
}

/// Expressions de plusieurs mots (comparées après normalisation).
const ADULT_PHRASES: &[&[&str]] = &[
    &["private", "tv"],
    &["private", "hd"],
    &["pink", "x"],
    &["for", "adults"],
    &["pour", "adultes"],
    &["x", "rated"],
    &["nur", "fur", "erwachsene"],
    &["solo", "adultos"],
    &["per", "adulti"],
];

/// Écritures sans espaces entre les mots : recherchées telles quelles.
const ADULT_SCRIPTS: &[&str] = &[
    "для взрослых",
    "взрослые",
    "эротик",
    "эротич",
    "порно",
    "шалун",
    "成人",
    "アダルト",
    "성인",
    "للكبار",
    "סקס",
    "เรทอาร์",
];

/// Expressions trompeuses ignorées (« Adult Swim », radio « Adult Contemporary »…).
const NOT_ADULT: &[&[&str]] = &[
    &["adult", "swim"],
    &["young", "adult"],
    &["young", "adults"],
    &["adult", "education"],
    &["adult", "contemporary"],
    &["adult", "learning"],
    &["adult", "animation"],
    &["adult", "alternative"],
    &["jeunes", "adultes"],
    &["jovenes", "adultos"],
    &["vivid", "seats"],
];

/// Positions où commence l'expression `phrase` dans `words`.
fn phrase_at<'a>(words: &'a [&str], phrase: &'a [&str]) -> impl Iterator<Item = usize> + 'a {
    (0..(words.len() + 1).saturating_sub(phrase.len()))
        .filter(move |&i| words[i..i + phrase.len()] == *phrase)
}

/// Texte en minuscules, sans accents latins courants, ponctuation remplacée par des espaces
/// (« + » et « - » gardés pour « 18+ » et « x-rated »), entouré d'espaces.
fn normalize(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 2);
    out.push(' ');
    for c in raw.chars().flat_map(char::to_lowercase) {
        let c = match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
            'ç' => 'c',
            'è' | 'é' | 'ê' | 'ë' => 'e',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'ñ' => 'n',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' => 'o',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            'ß' => 's',
            c if c.is_alphanumeric() || c == '+' || c == '-' => c,
            _ => ' ',
        };
        out.push(c);
    }
    out.push(' ');
    out
}

/// Vrai si le texte contient une mention adulte, mot entier ou expression. Appelée pour
/// chaque chaîne de listes qui en comptent des dizaines de milliers : un seul découpage, sans
/// allocation par mot.
fn mentions_adult(text: &str) -> bool {
    if text.trim().is_empty() {
        return false;
    }
    let hay = normalize(text);
    if !hay.is_ascii() && ADULT_SCRIPTS.iter().any(|p| hay.contains(p)) {
        return true;
    }
    let words: Vec<&str> = hay.split_whitespace().collect();
    let mut ignored = vec![false; words.len()];
    for n in NOT_ADULT {
        for i in phrase_at(&words, n) {
            ignored[i..i + n.len()].iter_mut().for_each(|x| *x = true);
        }
    }
    // Mots entiers ; « 18+ » aussi collé à un mot (« Kino18+ »).
    let word_hit = words
        .iter()
        .zip(&ignored)
        .any(|(w, ign)| !ign && (adult_word(w) || w.ends_with("18+")));
    word_hit
        || ADULT_PHRASES
            .iter()
            .any(|p| phrase_at(&words, p).next().is_some())
}

/// Vrai si le nom ou le groupe (catégorie) indique un contenu réservé aux adultes.
pub fn is_adult(name: &str, group: Option<&str>) -> bool {
    mentions_adult(name) || group.is_some_and(|g| g.split([';', '|', '/', ',']).any(mentions_adult))
}

/// Indicateurs explicites des listes M3U (`adult="1"`, `censored="1"`, `tvg-nsfw="true"`…).
pub fn is_adult_flag(key: &str, value: &str) -> bool {
    matches!(
        key.to_ascii_lowercase().as_str(),
        "adult" | "is-adult" | "is_adult" | "tvg-adult" | "censored" | "nsfw" | "tvg-nsfw" | "xxx"
    ) && matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "y" | "on"
    )
}

/// Classifications réservées aux adultes (Jellyfin, Xtream) : « XXX », « AO », « X »…
pub fn is_adult_rating(raw: &str) -> bool {
    matches!(
        raw.trim().to_ascii_uppercase().as_str(),
        "XXX" | "X" | "AO" | "ADULT" | "ADULTS ONLY" | "18+ X" | "R18" | "R-18" | "R18+"
    )
}

/// Mentions propres aux films et émissions pour adultes (titres et sujets des catalogues).
const ADULT_MEDIA_HINTS: &[&str] = &[
    "perversion",
    "sexploitation",
    "nudity",
    "nudist",
    "naturist",
    "stag film",
    "burlesque strip",
    "striptease",
    "pin-up",
    "pinup",
    "sex film",
];

/// Contenu de bibliothèque réservé aux adultes : titre ou sujets. En cas de doute, il est
/// masqué (contenu adulte désactivé par défaut), mieux vaut cacher un film que l'inverse.
pub fn is_adult_media(title: &str, subjects: &[String]) -> bool {
    if mentions_adult(title) || subjects.iter().any(|s| mentions_adult(s)) {
        return true;
    }
    let hay = normalize(&format!("{title} | {}", subjects.join(" | ")));
    ADULT_MEDIA_HINTS.iter().any(|h| hay.contains(h)) || hay.contains(" sex ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adult_media() {
        assert!(is_adult_media("Felicia, Les Mille Et Une Perversion", &[]));
        assert!(is_adult_media(
            "Some film",
            &["Erotica".into(), "1970s".into()]
        ));
        assert!(!is_adult_media(
            "Fear And Desire",
            &["Drama".into(), "War".into()]
        ));
        assert!(!is_adult_media("Sussex Downs", &[]));
        assert!(is_adult_media("Something", &["Pornographie".into()]));
        assert!(!is_adult_media(
            "Adult Swim Classics",
            &["Animation".into()]
        ));
    }
    #[test]
    fn ratings() {
        assert_eq!(age_from_rating("-12"), Some(12));
        assert_eq!(age_from_rating("PEGI 16"), Some(16));
        assert_eq!(age_from_rating("FSK18"), Some(18));
        assert_eq!(age_from_rating("TV-MA"), Some(18));
        assert_eq!(age_from_rating("PG-13"), Some(13));
        assert_eq!(age_from_rating("Tous publics"), Some(0));
        assert_eq!(age_from_rating("inconnu"), None);
        assert!(is_adult("Chaîne XXX", None));
        assert!(is_adult("Film", Some("Adult 18+")));
        assert!(!is_adult("France 2", Some("Généraliste")));
    }

    #[test]
    fn adult_channels_detected() {
        // Groupes et catégories, en plusieurs langues et écritures.
        for (name, group) in [
            ("Canal 1", Some("XXX")),
            ("Some channel", Some("Adults | VOD")),
            ("Ch", Some("FOR ADULTS")),
            ("Ch", Some("Pour adultes")),
            ("Ch", Some("Erwachsene")),
            ("Ch", Some("Solo adultos")),
            ("Ch", Some("Для взрослых")),
            ("Ch", Some("成人频道")),
            ("Ch", Some("News;XXX")),
            ("Ch", Some("NSFW")),
            ("Kino18+", None),
            ("Playboy TV", None),
            ("Dorcel TV HD", None),
            ("Private TV", None),
            ("Brazzers TV Europe", None),
            ("Шалун", None),
            ("Erotik Kanal", None),
            ("Hustler HD", Some("Premium")),
        ] {
            assert!(
                is_adult(name, group),
                "{name} / {group:?} devrait être adulte"
            );
        }
    }

    #[test]
    fn adult_false_positives() {
        for (name, group) in [
            ("Adult Swim", Some("Animation")),
            ("Cartoon Network / Adult Swim", None),
            ("CNN International", Some("News")),
            ("France 24", Some("Info")),
            ("BBC News", Some("News")),
            ("HOT 3", Some("Entertainment")),
            ("Hot 97", Some("Music")),
            ("Sussex TV", None),
            ("Essex Radio", Some("Adult Contemporary")),
            ("Middlesex Channel", None),
            ("Canal+ Sport", None),
            ("Sport 1+", None),
            ("TF1 Séries Films", Some("Cinéma")),
            ("Young Adult Books", Some("Young Adults")),
            ("Arte", Some("Culture;Documentaire")),
            ("Kids TV 18", Some("Kids")),
            ("Sextant TV", None),
            ("Pornic Infos", None),
            ("Vividly", None),
        ] {
            assert!(
                !is_adult(name, group),
                "{name} / {group:?} ne devrait pas être adulte"
            );
        }
    }

    #[test]
    fn adult_flags_and_ratings() {
        assert!(is_adult_flag("adult", "1"));
        assert!(is_adult_flag("censored", "true"));
        assert!(!is_adult_flag("adult", "0"));
        assert!(!is_adult_flag("tvg-id", "1"));
        assert!(is_adult_rating("XXX"));
        assert!(is_adult_rating("AO"));
        assert!(!is_adult_rating("R"));
        assert!(!is_adult_rating("TV-MA"));
    }
}
