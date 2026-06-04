# TaskEarn Production Deployment Checklist

## 1. Required external services

Create these before deploying:

- MongoDB Atlas database cluster
- Cloudinary account for proof-image uploads
- Render/VPS/Node hosting account

## 2. Required environment variables on hosting

Do not upload `.env`. Add these in your hosting dashboard:

```env
NODE_ENV=production
PORT=4000
NODE_VERSION=20

MONGODB_URI=mongodb+srv://USER:PASSWORD@cluster.mongodb.net/taskearn?retryWrites=true&w=majority
JWT_SECRET=CHANGE_TO_A_LONG_RANDOM_SECRET
JWT_EXPIRES_IN=7d

CLIENT_URL=https://your-domain.com
FRONTEND_URL=https://your-domain.com
JSON_LIMIT=2mb

ADMIN_USERNAME=admin
ADMIN_PASSWORD=CHANGE_THIS_STRONG_ADMIN_PASSWORD_BEFORE_DEPLOY
ADMIN_NAME=Admin
ADMIN_EMAIL=admin@example.com
ADMIN_PHONE=
ADMIN_BIRTH=1990
SYNC_ADMIN_PASSWORD_ON_START=false

MIN_WITHDRAW=250000
MIN_APPROVED_TASKS=10
MILESTONE_TASK_COUNT=10
MILESTONE_BONUS=50000
MAX_IMAGE_BYTES=8388608
MAX_IMAGES_PER_SUBMISSION=6

REQUIRE_CLOUDINARY_UPLOAD=true
CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret
CLOUDINARY_FOLDER=taskearn/submissions

DISABLE_MONGO_TRANSACTIONS=false
```

## 3. Render commands

Build command:

```bash
cd server && npm install
```

Start command:

```bash
cd server && npm start
```

## 4. Production test flow

After deploy, test:

1. Open `/api/health`.
2. Register user.
3. Login user.
4. Submit task with proof images.
5. Login admin.
6. Approve submission.
7. Confirm user balance and transaction history update.
8. Complete 10 approved tasks and claim bonus.
9. Create withdrawal request.
10. Admin marks withdrawal paid.
