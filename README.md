<div align="center">
  <h1>Moodle Quiz Sync — Server</h1>
  <p>
    <b>Легкий REST API сервер на Node.js та вбудованому SQLite для синхронізації бази питань і статистики тестів між групами та різними університетами Moodle.</b>
  </p>

  <p>
    <img src="https://img.shields.io/badge/Node.js-22+-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js 22+">
    <img src="https://img.shields.io/badge/Express-4.x-000000?style=for-the-badge&logo=express&logoColor=white" alt="Express">
    <img src="https://img.shields.io/badge/SQLite-node:sqlite-003b57?style=for-the-badge&logo=sqlite&logoColor=white" alt="SQLite">
    <a href="https://hub.docker.com/r/jermorg/moodle-quiz-sync-server">
      <img src="https://img.shields.io/badge/Docker%20Hub-jermorg%2Fmoodle--quiz--sync--server-2496ed?style=for-the-badge&logo=docker&logoColor=white" alt="Docker Hub">
    </a>
  </p>

  <p>
    <a href="https://github.com/jermorg/Moodle-Quiz-Sync">← Повернутися до клієнтського розширення</a>
    &nbsp;•&nbsp;
    <a href="https://hub.docker.com/r/jermorg/moodle-quiz-sync-server">Образ на Docker Hub</a>
  </p>
</div>

---

## 📑 Зміст

- [Як працює сервер](#architecture)
- [Налаштування токенів (`data/tokens.json`)](#tokens)
- [Змінні середовища](#env)
- [Запуск через Docker Hub (рекомендовано)](#docker)
- [Запуск через Node.js (із вихідного коду)](#nodejs)
- [Налаштування HTTPS (Mixed Content)](#https)
- [Специфікація REST API](#api)

---

<a id="architecture"></a>
## ⚙️ Як працює сервер

Сервер (`index.js`) побудований на базі **Express** та вбудованого модуля **`node:sqlite`**, тому не потребує встановлення зовнішніх баз даних. Усі дані зберігаються в одному файлі `data/quiz.db`.

- **Ізоляція по університетах (`site_url`):** кожен токен прив'язаний до адреси Moodle. Усі групи **одного** університету автоматично користуються спільною базою питань і відповідей, а дані **різних** університетів повністю ізольовані.
- **Авторизація без перезапуску:** усі запити захищені заголовком `Authorization: Bearer <token>`. Файл `data/tokens.json` перечитується автоматично після збереження змін.
- **Транзакційне злиття (`POST /api/sync`):** сервер об'єднує `correct_answers` та `wrong_answers`, автоматично прибирає підтверджені правильні варіанти з помилкових і оновлює `updated_at` лише за реальних змін.
- **Автоматична міграція:** під час запуску зі старою односайтовою `quiz.db` сервер робить резервну копію `data/quiz.db.pre-multisite-*.bak` і мігрує таблиці під `DEFAULT_SITE_URL` (або єдиний сайт із `user_progress` / `data/tokens.json`).
- **Інкрементальна віддача (`GET /api/db`):** клієнти завантажують лише записи свого сайту, у яких `updated_at > since`.

---

<a id="tokens"></a>
## 🗂 Налаштування токенів (`data/tokens.json`)

Створіть папку `data/` і покладіть у неї файл `data/tokens.json` (якщо клонуєте репозиторій — додайте `data/` у `.gitignore`, щоб не закомітити секрети):

```json
{
  "https://moodle.alpha-uni.edu.ua": {
    "cs-101": "токен_для_cs_101",
    "cs-102": "токен_для_cs_102"
  },
  "https://moodle.beta-uni.edu.ua": {
    "se-204": "токен_іншого_універу"
  }
}
```

Згенерувати надійний токен можна командою:
```bash
openssl rand -hex 24
```

Щоб додати нову групу чи відкликати доступ, достатньо відредагувати `data/tokens.json` — перезапускати контейнер не потрібно. При синтаксичній помилці в JSON сервер запише попередження в логи й продовжить працювати з попереднім валідним списком токенів.

---

<a id="env"></a>
## 🔑 Змінні середовища

| Змінна | Обов'язкова | За замовчуванням | Опис |
| :--- | :---: | :---: | :--- |
| `PORT` | Ні | `3000` | Порт HTTP-сервера. |
| `TOKENS_FILE` | Ні | `/app/data/tokens.json` | Шлях до файлу токенів (якщо монтуєте його окремо поза `data/`). |
| `DEFAULT_SITE_URL` | Ні | — | Адреса основного Moodle для міграції старої `quiz.db` або резервного `API_TOKEN`. |
| `API_TOKEN` | Ні | — | Резервний односайтовий токен (працює лише разом із `DEFAULT_SITE_URL`). |

---

<a id="docker"></a>
## 🐳 Запуск через Docker Hub (рекомендовано)

Готовий образ: **`jermorg/moodle-quiz-sync-server:latest`** (клонувати репозиторій не потрібно). База `quiz.db` і токени `tokens.json` зберігаються в локальній папці `./data`, примонтованій у `/app/data`.

### 1. Створіть `data/tokens.json`

```bash
mkdir -p data
cat <<'EOF' > data/tokens.json
{
  "https://moodle.alpha-uni.edu.ua": {
    "cs-101": "ЗАМІНИТИ_НА_ТОКЕН_CS_101"
  }
}
EOF
```

### 2. Запуск через `docker compose`

Створіть файл `docker-compose.yml`:

```yaml
services:
  moodle-sync:
    image: jermorg/moodle-quiz-sync-server:latest
    container_name: moodle-sync-server
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      - PORT=3000
      # Розкоментуйте при міграції старої односайтової quiz.db або для резервного API_TOKEN:
      # - DEFAULT_SITE_URL=https://moodle.alpha-uni.edu.ua
    volumes:
      - ./data:/app/data
```

> За потреби можна монтувати файл токенів окремо в режимі лише для читання: створіть `tokens.json` заздалегідь, додайте `- ./tokens.json:/app/tokens.json:ro` у `volumes` та `TOKENS_FILE=/app/tokens.json` у `environment`.

Запустіть контейнер:

```bash
docker compose up -d
```

Перевірте логи (має з'явитися рядок `Moodle Sync API listening on port 3000`):

```bash
docker logs --tail 30 moodle-sync-server
```

### 3. Запуск через `docker run`

```bash
docker run -d \
  --name moodle-sync-server \
  --restart unless-stopped \
  -p 3000:3000 \
  -v "$(pwd)/data:/app/data" \
  jermorg/moodle-quiz-sync-server:latest
```

### 4. Оновлення контейнера

Локальні `data/quiz.db` і `data/tokens.json` під час оновлення залишаються без змін.

* **Для `docker compose`:**
  ```bash
  docker compose pull && docker compose up -d
  ```
* **Для `docker run`:**
  ```bash
  docker pull jermorg/moodle-quiz-sync-server:latest
  docker stop moodle-sync-server && docker rm moodle-sync-server
  # Після цього знову виконайте команду docker run із пункту 3
  ```

### 5. Перехід зі старої односайтової `quiz.db`

Якщо у `./data/` уже є стара база без `site_url`, перед першим запуском нового образу вкажіть `DEFAULT_SITE_URL=https://moodle.alpha-uni.edu.ua` (або залиште лише один сайт у `data/tokens.json`). Сервер автоматично створить резервну копію `data/quiz.db.pre-multisite-*.bak` і виконає міграцію — перевірити результат можна через `docker logs moodle-sync-server`.

---

<a id="nodejs"></a>
## 🟢 Запуск через Node.js (із вихідного коду)

> ⚠️ **Вимога до версії:** оскільки використовується вбудований модуль `node:sqlite`, необхідний **Node.js 22.5+** (рекомендовано Node.js 22 LTS).

1. Клонуйте гілку `server`:
   ```bash
   git clone -b server https://github.com/jermorg/Moodle-Quiz-Sync.git moodle-sync-server
   cd moodle-sync-server
   ```
2. Встановіть залежності:
   ```bash
   npm ci --omit=dev
   ```
3. Скопіюйте шаблон токенів та відредагуйте його:
   ```bash
   mkdir -p data
   cp tokens.example.json data/tokens.json
   ```
4. Запустіть сервер:
   ```bash
   node index.js
   ```
   У консолі з'явиться повідомлення:
   `Moodle Sync API listening on port 3000 (...)`

За потреби зібрати Docker-образ локально з цього ж репозиторію можна командою:
```bash
docker build -t moodle-sync-server .
```

---

<a id="https"></a>
## 🔒 Налаштування HTTPS (важливо для браузера)

Оскільки сам портал Moodle працює по захищеному протоколу `https://`, браузер заблокує запити розширення до сервера, якщо вказати звичайну HTTP-адресу за IP (політика *Mixed Content*).

- **Для публічного доступу** — проксіюйте порт `3000` через reverse-proxy з SSL-сертифікатом:
  - **Cloudflare Tunnel (`cloudflared`)** — найшвидший спосіб отримати `https://` домен без відкриття портів на роутері чи VPS;
  - **Nginx Proxy Manager** або **Caddy** — автоматичний випуск сертифікатів Let's Encrypt.

---

<a id="api"></a>
## 🔌 Специфікація REST API

Усі запити повинні містити заголовок `Authorization: Bearer <token>`. Якщо клієнт передає `siteUrl`, який не збігається із сайтом токена, сервер повертає `403`.

| Метод | Ендпоінт | Параметри / Тіло запиту | Відповідь |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/ping` | — | `{ "status": "ok", "siteUrl": "...", "group": "cs-101", "totalQuestions": 150, "totalTests": 12 }` |
| `GET` | `/api/db` | `?since=<timestamp>` | `{ "serverTime": 1730000000000, "items": [...], "tests": {...}, "courses": {...} }` |
| `POST` | `/api/meta` | `{ "courseId": "10", "courseName": "...", "tests": [...] }` | `{ "status": "ok", "tests": {...}, "courses": {...} }` |
| `POST` | `/api/profile/sync` | `{ "userId": "42", "completedTests": {...}, "removedTests": [...] }` | `{ "status": "ok", "completedTests": {...} }` |
| `POST` | `/api/sync` | `{ "testId": "123", "items": [...], ... }` | `{ "status": "ok", "merged": 10, "total": 155, "tests": {...}, "courses": {...} }` |