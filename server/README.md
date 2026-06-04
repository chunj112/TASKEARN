Task Earn Backend

## Local run

1. Copy environment example:

```bash
cp server/.env.example server/.env
```

2. For local development, set either `MONGO_URI` or `MONGODB_URI`. For production, use a MongoDB Atlas `MONGODB_URI`.

3. Install dependencies and start:

```bash
cd server
npm install
npm run dev
```

Open:

```text
http://localhost:4000
```

## Production structure

Only `/public` is served as static frontend. Backend source inside `/server` is not public.

```text
public/
  index.html
  app.js
  style.css
  images/
server/
  server.js
  routes/
  models/
  middleware/
  utils/
```

## Required production variables

```env
NODE_ENV=production
MONGODB_URI=mongodb+srv://...
JWT_SECRET=long_random_secret
CLIENT_URL=https://your-domain.com
FRONTEND_URL=https://your-domain.com
ADMIN_USERNAME=admin
ADMIN_PASSWORD=strong_password
SYNC_ADMIN_PASSWORD_ON_START=false
REQUIRE_CLOUDINARY_UPLOAD=true
CLOUDINARY_CLOUD_NAME=...
CLOUDINARY_API_KEY=...
CLOUDINARY_API_SECRET=...
```

## Uploads

Proof images use `multipart/form-data` with field name `screenshots`. The backend uses `multer` memory storage, validates PNG/JPG/WEBP, then uploads to Cloudinary in production.

## Render deploy

Build command:

```bash
cd server && npm install
```

Start command:

```bash
cd server && npm start
```

## Full flow test checklist

1. Visit `/api/health`.
2. Register a user.
3. Login as user.
4. Submit a task with image proof.
5. Login as admin.
6. Approve the submission.
7. Check user balance and transaction history.
8. Complete 10 approved tasks and claim milestone bonus.
9. Create withdrawal request.
10. Admin marks withdrawal paid.
