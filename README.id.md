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
| `packages/core` | Antarmuka *engine*, *loop* Zeta dan `ZetaEngine`, antarmuka penyedia model, *system prompt* Zeta, registri *tool*, *policy engine*, pemotongan keluaran, serta *stub* dan *compaction* history lama. Input media: `UserInput` (teks + gambar, video, dan dokumen), `Engine.accepts`, `prepareInput` | 02, 03, 05, 06 |
| `packages/claude-agent` | `AgentSdkEngine`: *loop* Claude Agent SDK dengan kebijakan dan *tool* Zeta | 02 |
| `packages/openai` | `OpenAiProvider`: penyedia untuk API Chat Completions yang kompatibel dengan OpenAI (*tool call*, gambar, teks *thinking*, JSON untuk *memory writer*). Alibaba Model Studio Token Plan: *endpoint* dan daftar model. Netra: *endpoint*, daftar model dari API, harga | 02 |
| `packages/memory` | Penyimpanan SQLite (`~/.zeta/memory.db`): fakta dengan satu nilai berlaku per subjek, episode dengan FTS5, namespace. Tool `memory_search`, `memory_write`, `memory_replace`, `memory_invalidate`. Blok memori (profil + fakta dan episode terkait) di setiap giliran. Memory writer (model smol, mati secara bawaan), saran, tampilan `USER.md` / `MEMORY.md`, decay | 04 |
| `packages/config` | Berkas pemilik di `~/.zeta` yang dipakai bersama oleh CLI dan *daemon*: `config.json`, `secrets/keys.json` | — |
| `packages/gateway` | Tipe `InboundEvent` dan `ChannelAdapter`, *session manager* (satu giliran sekaligus per obrolan, `/stop`, `/new`, `/status`, `/compact`, *compaction* saat idle), sesi di SQLite (`~/.zeta/gateway.db`), persetujuan pemilik dengan tombol dan batas waktu, pertanyaan ya/tidak ke pengirim, adaptor Telegram (grammY, obrolan pribadi dan grup yang terdaftar, *topic*, daftar pengirim yang diizinkan, foto, video, dan dokumen) | 05, 06 |
| `packages/scheduler` | Job di SQLite (`~/.zeta/scheduler.db`): cron (5 field, zona waktu pemilik) dan *follow-up*. Tool `schedule_task`, `list_scheduled`, `cancel_scheduled`. *Heartbeat*: kode memeriksa sumber dulu, lalu satu panggilan *router* (model smol) hanya jika ada catatan. *Interrupt policy*: jam tenang, batas pesan per jam, *digest*, dan *mute* per tipe event | 06 |
| `packages/tools` | Tool Glob yang membaca `.gitignore`, juga di luar repositori git. `settings_get` / `settings_set`: zona waktu pemilik, *memory writer*, dan batas *compaction* di `~/.zeta/config.json` (perubahan butuh persetujuan). *Tool* untuk Zeta *engine*: `Read`, `Write`, `Edit`, `Grep`, `Bash`, `WebFetch`, `read_output` | 02 |
| `packages/skills` | Folder *skill* dengan `SKILL.md` di `~/.zeta/skills` dan `<cwd>/.zeta/skills`. Indeks *skill* di *system prompt*, tetap sama selama satu sesi. Tool `load_skill` | 07 |
| `packages/runner` | Frame video dengan ffmpeg (`extractFrames`). Teks PDF dengan unpdf (`pdfText`). *Shell runner* untuk `Bash`: *environment* bersih (tanpa API key), batas waktu, batas keluaran. Tanpa *sandbox* pada versi 1 | 05, 06 |
| `packages/evals` | Belum diisi | 08 |
| `apps/cli` | REPL sederhana: `AgentSdkEngine` (Anthropic) atau `ZetaEngine` (Alibaba), saran langsung untuk perintah `/` dan berkas `@` (`@file` melampirkan isi berkas setelah lolos pemeriksaan kebijakan; `@foto.png`, `@klip.mp4`, dan `@laporan.pdf` melampirkan gambar, video, atau PDF), persetujuan di terminal, biaya per giliran, `/memory` untuk membaca dan mengubah memori, `/skills` untuk melihat daftar *skill*, serta peran model (default, smol) di `/model`, `zeta setup` (*onboarding*, bisa per bagian), `zeta daemon` (menjalankan *daemon*), Alt+Backspace / Ctrl+Backspace menghapus satu kata, input multibaris | 02, 04, 05, 06 |
| `apps/daemon` | *Daemon* Telegram: obrolan pemilik memakai mode assistant dengan memori; pengirim yang diizinkan memakai mode chat tanpa *tool* berkas, *shell*, atau memori. *Scheduler*: job berjalan di sesi *background*, hasilnya dikirim ke obrolan pemilik; perintah pemilik `/jobs`, `/mute`, `/unmute`. Dijalankan dengan `zeta daemon` | 01, 06 |

## Perintah

```sh
bun install
bun test
bun run typecheck
bun run zeta -- --mode coding-edit   # REPL; opsi: --mode, --model, --cwd
bun run zeta setup                   # onboarding, lihat bagian Setup di bawah
bun run daemon                       # daemon Telegram, lihat bagian Daemon Telegram di bawah
```

### Perintah global `zeta`

```sh
cd apps/cli && bun link   # cukup sekali; menambahkan `zeta` ke ~/.bun/bin
zeta --mode coding-edit   # bisa dari direktori mana saja; --cwd = direktori saat ini
zeta setup                # onboarding
zeta daemon               # daemon Telegram
```

Tautan ini mengarah ke kode sumber sehingga setiap perubahan langsung berlaku. Untuk menghapusnya, jalankan `bun unlink` di `apps/cli`.

### Input multibaris

Enter mengirim pesan. Tombol berikut menambah baris baru:

- Ctrl+J: di semua terminal.
- Alt+Enter: di sebagian besar terminal. Windows Terminal memakai Alt+Enter untuk layar penuh; gunakan Ctrl+J di sana.
- Shift+Enter: hanya jika terminal mengirimnya sebagai `ESC [13;2u`. Sebagian besar terminal mengirimnya sebagai Enter biasa. Di Windows Terminal, tambahkan ini ke `actions` di `settings.json`:

  ```json
  { "command": { "action": "sendInput", "input": "\u001b[13;2u" }, "keys": "shift+enter" }
  ```

Teks yang di-*paste* dengan beberapa baris tetap di input dan tidak terkirim: terminal harus mendukung *bracketed paste* (Windows Terminal, sebagian besar terminal Linux dan macOS). Panah atas dan bawah berpindah antarbaris; di baris pertama atau terakhir, keduanya menelusuri riwayat. Home, End, Ctrl+A, Ctrl+E, dan Ctrl+U bekerja pada baris tempat kursor berada.

### *Skill*

*Skill* adalah folder dengan `SKILL.md`: *front matter* berisi `description` (dan `name` opsional), lalu instruksinya. Folder itu juga boleh berisi berkas referensi dan *script*.

```markdown
---
name: weekly-report
description: Write the weekly report from the notes in ~/notes. Use when the owner asks for the weekly report.
---

1. Read the notes of this week ...
```

- Folder: `~/.zeta/skills/<nama>/` (global) dan `<cwd>/.zeta/skills/<nama>/` (proyek). *Skill* proyek menutupi *skill* global yang namanya sama.
- Nama diambil dari `name` di *front matter*, atau dari nama folder: huruf kecil, angka, dan `-`, maksimal 64 karakter. Folder tanpa `description` dilewati.
- *System prompt* berisi satu baris per *skill* (nama dan deskripsi, dipotong di 250 karakter). Model memanggil `load_skill(name)` untuk mendapat instruksi, path folder, dan daftar berkasnya. *Script* dijalankan lewat `Bash` dengan kebijakan biasa.
- Daftar dibaca di giliran pertama sesi dan tetap sama selama sesi itu (*prompt cache*). *Skill* baru atau yang diubah baru berlaku di sesi berikutnya (`/new`). `load_skill` membaca berkas yang terbaru.
- `/skills` di CLI (atau `zeta skills`) menampilkan daftar *skill* dan folder yang dilewati. Layar awal menyebut *skill* dari folder proyek.
- Untuk sekarang semua *skill* dianggap milik pemilik: baca dulu *skill* di repositori milik orang lain sebelum memakai Zeta di sana. Pengirim yang diizinkan di Telegram tidak mendapat *skill*.

Salin *skill* dari folder *agent* lain (bawaan `~/.agents/skills`) ke `~/.zeta/skills`:

```sh
zeta skills sync                        # checklist: Space memilih, a memilih semua atau tidak sama sekali, Enter menyalin
zeta skills sync find-docs skill-creator   # hanya skill ini, tanpa checklist
zeta skills sync --all                  # semua skill
zeta skills sync --from ~/.claude/skills   # folder sumber lain
```

- *Sync* menyalin folder (bukan *link*) dan menyimpan *hash* tiap salinan di `~/.zeta/skills/.sync.json`.
- *Sync* berikutnya: *skill* yang sumbernya berubah tampil sebagai "update" (sudah terpilih di *checklist*). Jika kamu juga mengubah salinannya, Zeta bertanya dulu sebelum menimpa; tanpa terminal, perubahanmu dipertahankan. Salinan yang kamu ubah sementara sumbernya tidak berubah tetap seperti itu.
- Folder di `~/.zeta/skills` yang tidak dibuat oleh *sync* tidak pernah diubah. *Skill* yang dihapus dari sumber tetap punya salinan; *sync* menyebutkannya.

### *Setup*

```sh
zeta setup             # bertanya: Full atau Minimal
zeta setup --minimal   # login/API key, model default, memory writer
zeta setup --full      # Minimal + peran model, steer, Telegram, scheduler
zeta setup gateway     # hanya satu bagian; boleh lebih dari satu: zeta setup provider model
```

Bagian yang tersedia: `provider` (login/API key), `model` (model default dan *effort*), `roles` (smol), `memory`, `steer`, `gateway` (Telegram, bisa juga `telegram`), `scheduler`. Bagian selalu dijalankan dengan urutan ini. `model` dan `roles` butuh *sign-in*; jika belum ada, jalankan `zeta setup provider` dulu.

Bagian `provider` menanyakan penyedia mana yang dipakai, lalu cara masuknya.

Menjalankan `zeta` pertama kali tanpa `~/.zeta/config.json` juga menawarkan *setup* yang sama (boleh dilewati). Kamu bisa menjalankan `zeta setup` lagi kapan saja: nilai yang sudah tersimpan menjadi pilihan awal tiap pertanyaan, dan Ctrl+C mempertahankan apa yang sudah kamu simpan sebelumnya. *Setup* menulis `~/.zeta/config.json` dan `~/.zeta/secrets/keys.json`; kamu tetap bisa mengeditnya sendiri.

### Penyedia model (*provider*)

| Penyedia | *Engine* | Cara masuk | Model |
| :--- | :--- | :--- | :--- |
| Anthropic | `AgentSdkEngine` (Claude Agent SDK) | Login Claude Code, `ANTHROPIC_API_KEY`, atau key yang tersimpan | Dari Agent SDK |
| Alibaba Model Studio | `ZetaEngine` (*loop* Zeta sendiri) | `ALIBABA_API_KEY`, atau key yang tersimpan | Daftar tetap Token Plan: Qwen3.8 Max (default), Qwen3.8 Flash, Qwen3.7, DeepSeek V4, GLM-5, dan lainnya |
| Netra | `ZetaEngine` (*loop* Zeta sendiri) | `NETRA_API_KEY`, atau key yang tersimpan | Dari API Netra (`/v1/models`). Sekarang: DeepSeek V4.1 Flash (default) |

Alibaba Model Studio:

- Hanya **Token Plan** (Personal atau Team), internasional. Token Plan hanya punya satu region, Singapura: `https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1` (API kompatibel OpenAI).
- Ambil key di konsol Model Studio: Token Plan → My Subscription. Key Token Plan diawali `sk-sp-`. Key *pay-as-you-go* atau Coding Plan tidak bisa dipakai di *endpoint* ini.
- Alibaba hanya mengizinkan Token Plan untuk pemakaian interaktif di *coding tool* dan *agent tool*. Job terjadwal, *heartbeat*, dan *memory writer* adalah panggilan tanpa pemilik. Kalau kamu memakai Alibaba untuk itu, itu keputusanmu sendiri.
- Zeta *engine* memakai *tool* Zeta sendiri: `Read`, `Write`, `Edit`, `Grep`, `Glob`, `Bash` (PowerShell di Windows, bash di sistem lain, tanpa API key Zeta), `WebFetch`, dan `read_output`. Belum ada pencarian web.
- Gambar: hanya Qwen3.8 Max, Qwen3.8 Flash, dan Qwen3.7 Plus yang bisa membacanya. Model lain mendapat catatan teks.
- *Effort* (`/effort`, `/model`): dikirim sebagai `reasoning_effort`, hanya dengan level yang diterima model: Qwen3.8 Max dan Flash `low`, `medium`, `xhigh` (default `xhigh`); DeepSeek V4 Pro dan GLM-5.2 `high`, `max`; DeepSeek V4.1 Flash `low`, `high`, `max`; GLM-5.3 `low`, `high`, `max`. Alibaba tidak mendokumentasikan level untuk model lain, jadi model itu tidak punya level. "default" tidak mengirim *effort*: model memakai default-nya sendiri.
- Biaya: Token Plan menghitung kuota bulanan, bukan dolar, jadi biaya per giliran tampil $0. Batas *step* tetap berlaku (lihat [Step per giliran](#step-per-giliran)).
- Batas output: Zeta tidak mengirim batas, jadi model memakai batasnya sendiri. Batas itu juga menghitung *thinking*, dan *effort* tinggi bisa berpikir lama. Kalau batas memotong jawaban sebelum jawaban dimulai, giliran berakhir dengan error yang menjelaskannya; pakai *effort* yang lebih rendah.
- Mengganti penyedia di `/model` memulai sesi baru, karena tiap *engine* menyimpan riwayat dalam bentuk berbeda.
- Riwayat Zeta *engine* hanya ada di memori proses: setelah *daemon* restart, chat Alibaba mulai dari awal. Memori jangka panjang tetap ada.

Netra:

- API yang kompatibel dengan OpenAI di `https://api.netra.sh/v1`. Ambil key di app.netra.sh (API Keys). Netra memakai saldo prabayar dalam USD; saldo habis memberi HTTP 402.
- Daftar model, *context window*, dukungan gambar, dan harga diambil dari `GET /v1/models`, jadi model Netra yang baru langsung muncul di `/model` tanpa update Zeta. Zeta memuat daftar saat start kalau key ada, dan lagi di setiap `/model`.
- Biaya: Zeta menghitung biaya tiap panggilan dari jumlah token dan harga di daftar (input, input *cached*, output). Kalau daftar gagal dimuat, biaya tampil $0.
- *Effort* (`/effort`, `/model`): dikirim sebagai `reasoning: { "effort": ... }`. DeepSeek V4.1 Flash menerima `low`, `high`, `max` (`medium` sama dengan `high`). Daftar model tidak memberi level, jadi model baru tidak punya level sampai Zeta menambahkannya. "default" tidak mengirim *effort*.
- *Thinking*: blok `reasoning_details` dikirim kembali tanpa diubah di request berikutnya, sesuai syarat Netra untuk *tool call*.
- Batas output, *tool*, dan riwayat: sama seperti Alibaba (di atas).

### *Daemon* Telegram

`zeta setup gateway` bisa mengerjakan langkah 1 sampai 3 untukmu: ia memeriksa token bot, lalu menyimpan token dan pengaturanmu.

1. Buat bot lewat [@BotFather](https://t.me/BotFather), lalu salin token-nya.
2. Simpan token di `~/.zeta/secrets/keys.json`: `{ "telegram": "<token>" }`.
3. Simpan user ID Telegram kamu di `~/.zeta/config.json`:

   ```json
   { "telegram": { "owner": 123456789, "allow": [], "groups": [], "cwd": "D:/work" } }
   ```

   `allow` (opsional): user ID pengirim yang diizinkan. `groups` (opsional): chat ID grup tempat Zeta menjawab. `cwd` (opsional): folder kerja; bawaannya folder *home*.
4. Jalankan: `zeta daemon` (dari repo: `bun run daemon`). Hentikan: Ctrl+C.

#### Menjalankan sebagai *service* (Linux, systemd)

Di server, jalankan *daemon* sebagai *service* systemd: ia menyala saat *boot* dan setelah *crash*.

```sh
zeta service install     # sebagai user-mu sendiri, bukan root; sudo meminta password
zeta service status
zeta service logs        # journalctl -u zeta -f
zeta service uninstall   # ~/.zeta tetap ada
```

`install` menulis `/etc/systemd/system/zeta.service`. *Service* berjalan sebagai user yang meng-*install*-nya, dengan `~/.zeta` dan login Claude milik user itu. Jalankan `install` lagi setelah memindahkan repo atau memperbarui bun. Hentikan dulu `zeta daemon` yang jalan di terminal: dua *daemon* dengan satu token bot akan bentrok.

Di dalam *service*, pemilik bisa mengirim `/restart` di Telegram. *Daemon* berhenti, systemd menyalakannya lagi, dan Zeta mengirim "Zeta is back" ke obrolan atau *topic* tempat perintah itu dikirim. Giliran yang sedang berjalan dihentikan.

#### Menjalankan saat login (Windows)

Di laptop Windows, perintah yang sama membuat Zeta menyala setelah kamu login, tanpa jendela, dan menyala lagi setelah *crash*:

```sh
zeta service install     # tanpa admin; Zeta langsung jalan
zeta service status
zeta service logs        # ~/.zeta/logs/daemon.log, sampai Ctrl+C
zeta service uninstall   # ~/.zeta tetap ada
```

`install` menulis nilai `Zeta` di `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`. Isinya `zeta daemon --supervise` yang dijalankan lewat `conhost --headless`. Supervisor itu menjalankan *daemon*, lalu menjalankannya lagi setelah `/restart` (1 detik) atau *crash* (10 detik). Output masuk ke `~/.zeta/logs/daemon.log`; log yang lebih dari 5 MB dipindah ke `daemon.log.1` saat supervisor mulai. Jalankan `install` lagi setelah memindahkan repo atau memperbarui bun. Kalau kamu mematikan Zeta di Settings > Apps > Startup, Windows tidak menjalankannya saat login, walaupun `status` tetap menulis "on".

`zeta daemon --supervise` juga bisa dijalankan sendiri di terminal, di sistem apa saja.

Zeta menjawab di obrolan pribadi dan di grup yang ada di `groups`. Pesan dari pengirim yang tidak dikenal tidak dibalas. Permintaan persetujuan dikirim ke obrolan atau *topic* sesi tersebut; tanpa jawaban dalam 5 menit = ditolak. Persetujuan untuk sesi pengirim yang diizinkan dikirim ke obrolan pribadi pemilik.

Saat Zeta bekerja, obrolan menampilkan "typing". Balasan dikirim sebagai *rich message* Telegram: judul, daftar, tabel, dan blok kode tampil terformat.

*Topic*: setiap *topic* adalah sesi tersendiri, baik di grup forum maupun di obrolan pribadi yang memakai *topic* (aktifkan *threaded mode* untuk bot di @BotFather). Balasan, notifikasi job, dan persetujuan kembali ke *topic* tempat sesi itu berada. *Digest* dikirim ke obrolan pribadi pemilik.

Grup: Zeta hanya menjawab pesan yang menyebut bot (`@bot_kamu`), membalas pesan bot, atau berupa perintah (`/status`, `/status@bot_kamu`). Setiap pengirim punya sesi sendiri di setiap *topic*, jadi pengirim yang diizinkan tidak pernah memakai sesi pemilik. Pemilik punya hak penuh di grup: anggota lain bisa membaca balasannya, jadi tambahkan hanya grup yang kamu percaya. Jika bot tidak menerima *mention*, matikan *privacy mode* di @BotFather (`/setprivacy`) atau jadikan bot admin.

#### Foto, video, dan dokumen

Pemilik dan pengirim yang diizinkan bisa mengirim foto, video, *video note*, dan dokumen (PDF, berkas teks, dan berkas kode). *Caption* menjadi teks pesan; di grup, *caption* harus menyebut bot. Satu album menjadi satu pesan. *Daemon* menyimpan berkas di `~/.zeta/media/<tanggal>/` dan menghapus folder hari yang lebih tua dari 7 hari saat *daemon* mulai.

- Bot hanya bisa mengambil berkas sampai 20 MB. Untuk berkas yang lebih besar, Zeta membalas bahwa berkas terlalu besar. Kirim klip yang lebih pendek, atau kompres dulu.
- Model bisa membaca gambar, tapi tidak bisa membaca video. Untuk video, Zeta bertanya dulu: "Extract up to 8 frames from each video with ffmpeg?" (tombol Yes / No; hanya pengirim yang bisa menjawab; tanpa jawaban dalam 5 menit = tidak). Jika ya, model menerima frame sebagai gambar; audio tidak dibaca. Jika tidak, model menerima catatan bahwa video tidak dibaca. Untuk ini, install [ffmpeg](https://ffmpeg.org) (`ffmpeg` dan `ffprobe` ada di PATH); tanpa ffmpeg, model menerima catatan.
- Anthropic (Agent SDK): gambar tetap ada di sesi dan dikirim lagi ke model di setiap pesan berikutnya, jadi gambar memakan token. Kirim `/new` setelah selesai dengan gambar itu. Balasan setelah foto atau video mengingatkan hal ini.
- Alibaba (Zeta *engine*): gambar dikirim ke model bersama pesannya dan 3 pesan kamu berikutnya. Setelah itu gambar diganti satu baris teks dan tidak memakan token lagi. Lihat [History sesi](#history-sesi).
- Dokumen:
  - Berkas teks atau kode masuk ke pesan sebagai teks.
  - Anthropic (Agent SDK) membaca PDF sampai 100 halaman sebagai PDF: teks, tabel, dan gambar. Sama seperti gambar, PDF tetap ada di sesi sampai `/new`.
  - Alibaba (Zeta *engine*), dan PDF yang lebih dari 100 halaman, menerima teks dari PDF. PDF hasil *scan* tidak punya teks: model menerima catatan.
  - Teks yang panjang dipotong setelah 500 baris. Model menerima *path* teks lengkapnya dan bisa membaca sisanya dengan `Read`.
  - Berkas lain (contoh: `.docx`, `.zip`) tidak dibaca: model menerima catatan. Foto yang dikirim sebagai berkas tetap dianggap foto.
  - Dokumen dari pengirim yang diizinkan dianggap *untrusted* (05): model hanya menerima teksnya, dan sesi masuk *guarded mode*.

CLI bekerja dengan cara yang sama: `@foto.png`, `@klip.mp4`, atau `@laporan.pdf` di *prompt* melampirkan berkas setelah lolos pemeriksaan kebijakan, dan pertanyaan video muncul sebagai *prompt* `[y/N]`.

#### *Scheduler*

Minta ke Zeta di obrolan, misalnya "setiap hari kerja jam 08:00, kirim agenda saya" atau "cek deploy 30 menit lagi". Agent membuat job dengan `schedule_task`. `/jobs` menampilkan daftar job, `/jobs rm <id>` membatalkan satu job.

Setiap notifikasi menyebutkan alasan pengirimannya. `/mute <type>` menghentikan notifikasi tipe itu, `/unmute <type>` menyalakannya lagi. Pengaturan opsional di `~/.zeta/config.json`:

```json
{
  "timezone": "America/New_York",
  "scheduler": { "quietHours": { "start": "22:00", "end": "07:00" }, "maxPerHour": 4, "digestMinutes": 60, "heartbeatMinutes": 30 }
}
```

`timezone`: zona waktu IANA kamu, jika kamu berada di zona yang berbeda dari mesin yang menjalankan Zeta. Jam cron, jam tenang, waktu *follow-up*, dan tanggal yang dilihat agent memakai zona ini, baik di *daemon* maupun di CLI. Jika kosong, zona waktu sistem yang dipakai. *Daemon* tidak mau berjalan jika nama zonanya tidak dikenal.

#### History sesi

Sesi di Zeta *engine* (Alibaba) menyimpan history di memori. Restart *daemon* memulai setiap obrolan lagi dengan history kosong. Zeta menjaga history tetap kecil. Satu giliran adalah satu pesan kamu beserta semua kerja dan balasan untuk pesan itu.

- Gambar: gambar dikirim ke model di gilirannya dan 3 giliran berikutnya. Setelah itu gambar diganti satu baris teks.
- Keluaran *tool* lama: saat sebuah *request* memakai setengah batas *compaction*, keluaran *tool* yang panjang dari giliran sebelum 3 giliran terakhir diganti catatan pendek dengan *handle* `read_output`, dan teks *thinking*-nya dihapus.
- *Compaction*: saat sebuah *request* memakai `compactPercent` dari *context window* model (*default* 70%), atau setelah `idleHours` tanpa pesan (*default* 6), giliran lama diganti satu ringkasan (tujuan, yang sudah selesai, kerja yang belum selesai, keputusan, berkas, dan koreksi dari kamu). 2 giliran terakhir tetap utuh. Model smol menulis ringkasan itu. Kalau *context window* model smol lebih kecil dari model *default*, model *default* yang menulisnya.
- `/compact` (Telegram dan CLI) menjalankan *compaction* sekarang. `/status` di Telegram dan baris setelah setiap giliran di CLI menampilkan ukuran *request* terakhir dan bagian yang di-*cache*, misalnya `82K / 1M tokens (8%) · 91% cached`.

*Context window* model diambil dari [models.dev](https://models.dev) (di-*cache* 7 hari). Kalau tidak ada, nilainya 128K. Kamu bisa mengisi nilai sendiri di `~/.zeta/config.json`:

```json
{
  "session": { "compactPercent": 70, "idleHours": 6 },
  "contextWindows": { "alibaba/qwen3.8-max": 262144 }
}
```

Kamu juga bisa meminta ke Zeta, misalnya "compact history di 50%". `idleHours: 0` mematikan *compaction* saat idle. Agent SDK (Anthropic) menyimpan dan melakukan *compaction* history-nya sendiri, jadi pengaturan ini tidak berlaku untuknya.

#### Step per giliran

Satu *step* adalah satu panggilan model. Giliran berhenti setelah 100 *step*, di semua mode dan di kedua *engine* (Zeta *engine* dan Agent SDK). Kamu bisa mengisi batas lain di `~/.zeta/config.json`:

```json
{
  "limits": { "maxSteps": 150 }
}
```

Nilainya harus bilangan bulat 1 atau lebih; nilai lain memakai 100. Batas biaya ($0.50 untuk chat dan assistant, $2 untuk coding dan background) dan batas waktu (10 menit, background 60) tetap ada, dan bisa menghentikan giliran sebelum batas *step*.

#### Mengubah pengaturan saat *daemon* berjalan

Kamu bisa bilang ke Zeta di obrolan, misalnya "saya sekarang di New York". Zeta mengubah pengaturannya dengan `settings_set`; setiap perubahan `~/.zeta/config.json` selalu butuh persetujuanmu (tombol Approve di Telegram, pertanyaan di CLI). Kamu juga bisa mengedit berkasnya sendiri.

CLI juga memantau berkas itu: `timezone`, `memoryAuto`, `session`, `contextWindows`, dan `limits` langsung berlaku, dan CLI menampilkan satu baris info. Model, *effort*, dan *steer* di CLI hanya diatur lewat `/model` dan `/steer`.

*Daemon* memantau berkas itu dan mengirim pesan untuk setiap perubahan:

- `timezone`, `scheduler`, `memoryAuto`, `session`, `contextWindows`, `limits`, model, dan *effort* langsung berlaku. Zona waktu baru juga menggeser jadwal berikutnya dari setiap job cron.
- `telegram` (pemilik, pengirim yang diizinkan, grup, folder kerja) baru berlaku setelah *restart*. Sampai saat itu, nilai lama tetap dipakai.
- Berkas yang salah (JSON rusak, nama zona waktu tidak dikenal) tidak mengubah apa pun. Pengaturan lama tetap dipakai.

Di dalam jam tenang, hanya notifikasi *urgent* yang langsung dikirim; notifikasi lain menunggu *digest*. `heartbeatMinutes: 0` mematikan *heartbeat*.
