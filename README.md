<div align="center">
  <h1>Moodle Quiz Helper — Sync Server</h1>
  <p>
    <b>Легкий REST API сервер на Node.js та вбудованому SQLite для синхронізації бази питань і статистики тестів між групами та різними університетами Moodle.</b>
  </p>

  <p>
    <img src="https://img.shields.io/badge/Node.js-22+-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js 22+">
    <img src="https://img.shields.io/badge/Express-4.x-000000?style=for-the-badge&logo=express&logoColor=white" alt="Express">
    <img src="https://img.shields.io/badge/SQLite-node:sqlite-003b57?style=for-the-badge&logo=sqlite&logoColor=white" alt="SQLite">
    <img src="https://img.shields.io/badge/Docker-Alpine-2496ed?style=for-the-badge&logo=docker&logoColor=white" alt="Docker">
  </p>

  <p>
    <a href="https://github.com/jermorg/Moodle-Quiz-Helper">← Повернутися до клієнтського розширення</a>
  </p>
</div>

---

## 📑 Зміст

- [Як працює сервер](#architecture)
- [Налаштування токенів (`tokens.json`)](#tokens)
- [Змінні середовища](#env)
- [Запуск через Docker (рекомендовано)](#docker)
- [Запуск через Node.js](#nodejs)
- [Налаштування HTTPS (Mixed Content)](#https)
- [Специфікація REST API](#api)

---

<a id="architecture"></a>
## ⚙️ Як працює сервер

Сервер (`index.js`) побудований на базі **Express** та вбудованого модуля **`node:sqlite`**, тому не потребує встановлення зовнішніх баз даних. Усі дані зберігаються в одному файлі `data/quiz.db`.

- **Ізоляція по університетах (`site_url`):** кожен токен прив'язаний до адреси Moodle. Усі групи **одного** університету автоматично користуються спільною базою питань і відповідей, а дані **різних** університетів повністю ізольовані.
- **Авторизація без перезапуску:** усі запити захищені заголовком `Authorization: Bearer <token>`. Файл `data/tokens.json` перечитується автоматично при зміні.
- **Транзакційне злиття (`POST /api/sync`):** сервер об'єднує `correct_answers` та `wrong_answers`, автоматично прибираючи підтверджені правильні варіанти з помилкових, та оновлює `updated_at` лише при реальній зміні відповідей або назв.
- **Автоматична міграція:** при запуску зі старою односайтовою `quiz.db` сервер створює резервну копію `data/quiz.db.pre-multisite-*.bak` і мігрує всі таблиці під `DEFAULT_SITE_URL` (або єдиний сайт із `user_progress` / `tokens.json`).
- **Інкрементальна віддача (`GET /api/db`):** клієнти завантажують лише записи свого сайту, у яких `updated_at > since`.

---

<a id="tokens"></a>
## 🗂 Налаштування токенів (`data/tokens.json`)

Скопіюйте `tokens.example.json` у `data/tokens.json` (не комітьте робочий файл у Git — додайте `data/` у `.gitignore`):

```json
{
  "https://dist.nupp.edu.ua": {
    "201-тк": "токен_для_201_тк",
    "201-ме": "токен_для_201_ме"
  },
  "https://moodle.other-uni.edu.ua": {
    "кн-101": "токен_іншого_універу"
  }
}
```

Згенерувати надійний токен:
```bash
openssl rand -hex 24
```

Щоб додати нову групу чи відкликати доступ, достатньо відредагувати `data/tokens.json` — перезапуск контейнера не потрібен. При синтаксичній помилці в JSON сервер залогує помилку й залишить попередню валідну конфігурацію.

---

<a id="env"></a>
## 🔑 Змінні середовища

| Змінна | Обов'язкова | За замовчуванням | Опис |
| :--- | :---: | :---: | :--- |
| `PORT` | Ні | `3000` | Порт HTTP-сервера. |
| `TOKENS_FILE` | Ні | `./data/tokens.json` | Шлях до файлу токенів (якщо потрібен окремий mount поза `data/`). |
| `DEFAULT_SITE_URL` | Ні | — | Адреса основного Moodle для міграції старої БД або резервного `API_TOKEN`. |
| `API_TOKEN` | Ні | — | Резервний односайтовий токен (працює лише разом із `DEFAULT_SITE_URL`). |

---

<a id="docker"></a>
## 🐳 Запуск через Docker (рекомендовано)

### 1. Підготуйте папку `data/`

```bash
mkdir -p data
cp tokens.example.json data/tokens.json
# Відредагуйте data/tokens.json
```

### 2. Через `docker compose`

Створіть файл `docker-compose.yml`:

```yaml
services:
  moodle-sync:
    build: .
    container_name: moodle-sync-server
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      - PORT=3000
      # Потрібно лише для міграції старої БД або якщо використовуєте API_TOKEN:
      # - DEFAULT_SITE_URL=https://dist.nupp.edu.ua
    volumes:
      - ./data:/app/data
```

> Якщо хочете монтувати `tokens.json` окремо за межами `data/`, створіть файл заздалегідь і додайте `- ./tokens.json:/app/tokens.json:ro` разом із `TOKENS_FILE=/app/tokens.json`.

Запуск:
```bash
docker compose up -d --build
```

### 3. Через `docker run`

```bash
docker build -t moodle-sync-server .

docker run -d \
  --name moodle-sync-server \
  --restart unless-stopped \
  -p 3000:3000 \
  -v $(pwd)/data:/app/data \
  moodle-sync-server
```

---

<a id="nodejs"></a>
## 🟢 Запуск через Node.js

> ⚠️ **Вимога до версії:** оскільки використовується вбудований модуль `node:sqlite`, необхідний **Node.js 22.5+** (рекомендовано Node.js 22 LTS).

1. Клонуйте гілку `server`:
   ```bash
   git clone -b server https://github.com/jermorg/Moodle-Quiz-Helper.git moodle-sync-server
   cd moodle-sync-server
   ```
2. Встановіть залежності:
   ```bash
   npm install --omit=dev
   ```
3. Створіть `data/tokens.json` на основі `tokens.example.json` та запустіть сервер:
   ```bash
   node index.js
   ```

---

<a id="https"></a>
## 🔒 Налаштування HTTPS (важливо для браузера)

Оскільки сам портал Moodle працює по захищеному протоколу `https://`, браузер заблокує запити розширення до сервера, якщо вказати звичайну HTTP-адресу за IP (політика *Mixed Content*).

- **Локально** (`http://localhost:3000` або `http://127.0.0.1:3000`) — працює напряму без додаткових налаштувань.
- **Для публічного доступу** — закрийте порт `3000` через reverse-proxy з SSL-сертифікатом:
  - **Cloudflare Tunnel (`cloudflared`)** — найшвидший спосіб отримати `https://` домен без відкриття портів на роутері чи VPS;
  - **Nginx Proxy Manager** або **Caddy** — автоматичний випуск сертифікатів Let's Encrypt.

---

<a id="api"></a>
## 🔌 Специфікація REST API

Усі запити повинні містити заголовок `Authorization: Bearer <token>`. Якщо клієнт передає `siteUrl`, який не збігається із сайтом токена, сервер повертає `403`.

| Метод | Ендпоінт | Параметри / Тіло запиту | Відповідь |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/ping` | — | `{ "status": "ok", "siteUrl": "...", "group": "201-тк", "totalQuestions": 150, "totalTests": 12 }` |
| `GET` | `/api/db` | `?since=<timestamp>` | `{ "serverTime": 1730000000000, "items": [...], "tests": {...}, "courses": {...} }` |
| `POST` | `/api/meta` | `{ "courseId": "10", "courseName": "...", "tests": [...] }` | `{ "status": "ok", "tests": {...}, "courses": {...} }` |
| `POST` | `/api/profile/sync` | `{ "userId": "42", "completedTests": {...}, "removedTests": [...] }` | `{ "status": "ok", "completedTests": {...} }` |
| `POST` | `/api/sync` | `{ "testId": "123", "items": [...], ... }` | `{ "status": "ok", "merged": 10, "total": 155, "tests": {...}, "courses": {...} }` |