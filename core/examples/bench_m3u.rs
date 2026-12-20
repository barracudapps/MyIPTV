//! Mesure : `cargo run --release -p iptv-core --example bench_m3u -- liste.m3u`
fn main() {
    let path = std::env::args().nth(1).expect("chemin d'une liste M3U");
    let text = std::fs::read_to_string(path).expect("lecture");
    for _ in 0..3 {
        let t = std::time::Instant::now();
        let pl = iptv_core::m3u::parse_m3u(&text, "s1");
        let parse = t.elapsed();
        let t = std::time::Instant::now();
        let json = serde_json::to_vec(&pl).unwrap();
        pieces(&pl);
        println!(
            "{} chaînes : analyse {:?}, JSON {:?} ({} Mo)",
            pl.channels.len(),
            parse,
            t.elapsed(),
            json.len() / 1_000_000
        );
    }
}

#[allow(dead_code)]
fn pieces(pl: &iptv_core::Playlist) {
    use std::time::Instant;
    let chs = &pl.channels;
    let t = Instant::now();
    let n = chs
        .iter()
        .filter(|c| iptv_core::parental::is_adult(&c.name, c.group.as_deref()))
        .count();
    println!("  adulte {:?} ({n})", t.elapsed());
    let t = Instant::now();
    for c in chs {
        std::hint::black_box(iptv_core::lang::detect(
            &c.name,
            c.group.as_deref(),
            c.language.as_deref(),
            c.country.as_deref(),
        ));
    }
    println!("  langues {:?}", t.elapsed());
    let t = Instant::now();
    for c in chs {
        std::hint::black_box(iptv_core::lang::detect_countries(
            &c.name,
            c.group.as_deref(),
            c.country.as_deref(),
            c.tvg_id.as_deref(),
        ));
    }
    println!("  pays {:?}", t.elapsed());
    let t = Instant::now();
    for c in chs {
        std::hint::black_box(iptv_core::vod::classify_m3u(c));
    }
    println!("  classement {:?}", t.elapsed());
    let t = Instant::now();
    for c in chs {
        std::hint::black_box(iptv_core::util::stable_key(&[
            c.tvg_id.as_deref().unwrap_or(""),
            &c.name,
            &c.url,
        ]));
    }
    println!("  clé {:?}", t.elapsed());
}
