//! Reprise d'un appareil à l'autre (« Continuer sur… ») sur le réseau local.
//!
//! Les appareils d'un même foyer partagent un code (saisi une fois, ou copié par le partage
//! de configuration). Il en dérive une clé AES-256-GCM qui chiffre chaque message : un appareil
//! du réseau qui ne connaît pas le code ne peut ni lire ce qui est regardé, ni lancer une
//! lecture. L'empreinte publique (`household_tag`) ne sert qu'à trier les appareils découverts.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::share::{normalize_code, stretch};

/// Écart toléré entre les horloges des appareils (secondes) : au-delà, le message est refusé
/// (rejeu d'un ancien message capturé sur le réseau).
pub const MAX_SKEW: i64 = 5 * 60;

/// Clé de chiffrement du foyer (coûteuse à calculer : à garder en mémoire).
pub fn household_key(code: &str) -> [u8; 32] {
    stretch("handoff", code)
}

/// Empreinte courte du code, publiée dans la découverte réseau.
pub fn household_tag(code: &str) -> String {
    let h: [u8; 32] = Sha256::digest(format!("myiptv-handoff-tag:{}", normalize_code(code))).into();
    h[..6].iter().map(|b| format!("{b:02x}")).collect()
}

pub fn seal(key: &[u8; 32], plain: &[u8], nonce: [u8; 12]) -> Vec<u8> {
    let cipher = Aes256Gcm::new(key.into());
    let mut out = nonce.to_vec();
    out.extend(
        cipher
            .encrypt(Nonce::from_slice(&nonce), plain)
            .expect("chiffrement AES-GCM"),
    );
    out
}

pub fn open(key: &[u8; 32], data: &[u8]) -> Result<Vec<u8>, String> {
    if data.len() < 12 + 16 {
        return Err("message illisible".into());
    }
    Aes256Gcm::new(key.into())
        .decrypt(Nonce::from_slice(&data[..12]), &data[12..])
        .map_err(|_| "code du foyer différent".to_string())
}

/// Ce qui est transmis : de quoi retrouver le contenu dans les sources de l'appareil qui
/// reprend (jamais d'adresse de flux : le contrôle parental du récepteur s'applique).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Handoff {
    /// « live » (chaîne), « vod » (film, épisode, radio…), ou « none » (rien en lecture).
    pub kind: String,
    /// Appareil d'origine (nom affiché).
    pub from: String,
    /// Horodatage d'envoi (secondes Unix).
    pub at: i64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tvg_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_id: Option<String>,
    /// Position de lecture (secondes) pour un film ou un épisode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<f64>,
}

/// Déchiffre et vérifie un message reçu (fraîcheur comprise).
pub fn receive(key: &[u8; 32], data: &[u8], now: i64) -> Result<Handoff, String> {
    let plain = open(key, data)?;
    let h: Handoff = serde_json::from_slice(&plain).map_err(|e| e.to_string())?;
    if (now - h.at).abs() > MAX_SKEW {
        return Err("message trop ancien (horloges des appareils à vérifier)".into());
    }
    Ok(h)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_freshness_and_wrong_code() {
        let key = household_key("ABCD-EFGH");
        let h = Handoff {
            kind: "vod".into(),
            from: "Salon".into(),
            at: 1000,
            ids: vec!["s:m1".into()],
            name: Some("Film".into()),
            tvg_id: None,
            episode_id: None,
            position: Some(61.5),
        };
        let sealed = seal(&key, &serde_json::to_vec(&h).unwrap(), [3; 12]);
        assert_eq!(
            receive(&household_key("abcd efgh"), &sealed, 1100).unwrap(),
            h
        );
        assert!(
            receive(&key, &sealed, 1000 + MAX_SKEW + 1).is_err(),
            "rejeu refusé"
        );
        assert!(receive(&household_key("ABCD-EFGJ"), &sealed, 1000).is_err());
        assert_eq!(household_tag("abcd-efgh"), household_tag("ABCD EFGH"));
        assert_eq!(household_tag("ABCD-EFGH").len(), 12);
    }
}
