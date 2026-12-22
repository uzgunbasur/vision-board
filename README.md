# Vision Board

Mantar panoya fotoğraf ve not asıp PNG olarak indirebildiğin bir vision board sitesi. Herkesin panosu ayrıdır: siteyi açan herkes panoları görür, sadece sahibi düzenler.

## Çalıştırma

[Node.js](https://nodejs.org) 20 veya üstü yeterli, başka kurulum yok.

- Windows: `Baslat.bat` dosyasına çift tıkla. Aynı Wi-Fi'daki cihazlar da bağlanabilir.
- Diğer: `node server.js`, sonra http://localhost:4870

## Görsel arama

Anahtarsız olarak Openverse ve Wikimedia Commons'ta arar; bunların hız sınırı düşüktür. Daha çok sonuç için `anahtarlar.ornek.json` dosyasını `anahtarlar.json` adıyla kopyalayıp [Pexels](https://www.pexels.com/api/) veya [Brave Search](https://brave.com/search/api/) anahtarını yaz.

## Ayarlar

| Ortam değişkeni | Varsayılan | |
|---|---|---|
| `PORT` | `4870` | |
| `HOST` | `127.0.0.1` | Ağdan erişim için `0.0.0.0` |
| `DATA_DIR` | `./veri` | Panolar ve görseller |
| `PEXELS_KEY`, `BRAVE_KEY` | | `anahtarlar.json` yerine kullanılabilir |
