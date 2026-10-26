# Zeta

[English](README.md) · Bahasa Indonesia

Zeta adalah *agent harness* berbasis bukti: asisten pribadi sekaligus agen pemrograman. *Runtime*-nya memakai Bun.

Desain: [docs/architectures/](docs/architectures/README.md)

## Motivasi

Hermes Agent dan OpenClaw adalah agen yang bagus. Namun, belum ada agen yang bisa membuktikan bahwa tugas yang hampir sama dapat diselesaikan dengan pemakaian token yang lebih sedikit.

Zeta dibuat untuk mencari bukti itu. Zeta tidak membuat riset baru, tetapi memakai bukti dari riset yang sudah terbit. Setiap klaim dari riset tersebut lalu diuji dengan evaluasi kami sendiri pada tugas nyata.

- **Keberhasilan tugas adalah ukuran utama.** Perubahan apa pun tidak boleh menurunkan tingkat keberhasilan.
- **Biaya per tugas yang berhasil adalah batasan.** Sebuah aturan desain hanya dipertahankan jika evaluasi menunjukkan bahwa aturan itu menjaga keberhasilan dan memakai lebih sedikit token.

Motivasi lengkap (dalam bahasa Inggris): [docs/architectures/00-motivation.md](docs/architectures/00-motivation.md)

## Struktur

| Lokasi | Status | Dokumen |
| :--- | :--- | :--- |
| `packages/core` | Antarmuka *engine*, *loop* Zeta, antarmuka penyedia model, registri *tool*, *policy engine*, dan pemotongan keluaran | 02, 03, 05 |
| `packages/claude-agent` | `AgentSdkEngine`: *loop* Claude Agent SDK dengan kebijakan dan *tool* Zeta | 02 |
| `packages/memory` | Penyimpanan SQLite (`~/.zeta/memory.db`): fakta dengan satu nilai berlaku per subjek, episode dengan FTS5, namespace. Tool `memory_search`, `memory_write`, `memory_replace`, `memory_invalidate`. Blok memori (profil + fakta dan episode terkait) di setiap giliran. Memory writer (model smol, mati secara bawaan), saran, tampilan `USER.md` / `MEMORY.md`, decay | 04 |
| `packages/config` | Berkas pemilik di `~/.zeta` yang dipakai bersama oleh CLI dan *daemon*: `config.json`, `secrets/keys.json` | — |
| `packages/gateway` | Tipe `InboundEvent` dan `ChannelAdapter`, *session manager* (satu giliran sekaligus per obrolan, `/stop`, `/new`, `/status`), sesi di SQLite (`~/.zeta/gateway.db`), persetujuan pemilik dengan tombol dan batas waktu, adaptor Telegram (grammY, hanya obrolan pribadi, daftar pengirim yang diizinkan) | 05, 06 |
| `packages/scheduler` | Belum diisi | 06 |
| `packages/tools` | Tool Glob yang membaca `.gitignore`, juga di luar repositori git | 02 |
| `packages/runner` | Belum diisi (*shell runner*, tanpa *sandbox* pada versi 1) | 05 |
| `packages/evals` | Belum diisi | 08 |
| `apps/cli` | REPL sederhana: `AgentSdkEngine`, saran langsung untuk perintah `/` dan berkas `@` (`@file` melampirkan isi berkas setelah lolos pemeriksaan kebijakan), persetujuan di terminal, biaya per giliran, `/memory` untuk membaca dan mengubah memori, serta peran model (default, smol, vision) di `/model` | 02, 04, 05, 06 |
| `apps/daemon` | *Daemon* Telegram: obrolan pemilik memakai mode assistant dengan memori; pengirim yang diizinkan memakai mode chat tanpa *tool* berkas, *shell*, atau memori | 01, 06 |

## Perintah

```sh
bun install
bun test
bun run typecheck
bun run zeta -- --mode coding-edit   # REPL; opsi: --mode, --model, --cwd
```

### Perintah global `zeta`

```sh
cd apps/cli && bun link   # cukup sekali; menambahkan `zeta` ke ~/.bun/bin
zeta --mode coding-edit   # bisa dari direktori mana saja; --cwd = direktori saat ini
```

Tautan ini mengarah ke kode sumber sehingga setiap perubahan langsung berlaku. Untuk menghapusnya, jalankan `bun unlink` di `apps/cli`.

### *Daemon* Telegram

1. Buat bot lewat [@BotFather](https://t.me/BotFather), lalu salin token-nya.
2. Simpan token di `~/.zeta/secrets/keys.json`: `{ "telegram": "<token>" }`.
3. Simpan user ID Telegram kamu di `~/.zeta/config.json`:

   ```json
   { "telegram": { "owner": 123456789, "allow": [], "cwd": "D:/work" } }
   ```

   `allow` (opsional): user ID pengirim yang diizinkan. `cwd` (opsional): folder kerja; bawaannya folder *home*.
4. Jalankan: `bun run daemon`. Hentikan: Ctrl+C.

Hanya obrolan pribadi yang dilayani. Pesan dari pengirim yang tidak dikenal tidak dibalas. Permintaan persetujuan dikirim ke obrolan pemilik; tanpa jawaban dalam 5 menit = ditolak.
