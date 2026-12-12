import { Router } from 'express';
import { User, loginSchema, mongoose, registerSchema } from '@hookrelay/core';
import type { Config } from '../config.js';
import { AppError, unauthorized } from '../errors.js';
import { auth, authenticate } from '../middleware/auth.js';
import { hashPassword, signToken, verifyPassword } from '../services/auth.js';
import { parse } from '../validate.js';

export function authRoutes(config: Config) {
  const router = Router();

  router.post('/register', async (req, res) => {
    const input = parse(registerSchema, req.body);
    try {
      const user = await User.create({ ...input, passwordHash: await hashPassword(input.password) });
      res.status(201).json({
        data: {
          token: signToken(user._id, config.jwtSecret, config.jwtExpiresIn),
          user: { id: user._id, name: user.name, email: user.email },
        },
      });
    } catch (err) {
      if (err instanceof mongoose.mongo.MongoServerError && err.code === 11000) {
        throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
      }
      throw err;
    }
  });

  router.post('/login', async (req, res) => {
    const { email, password } = parse(loginSchema, req.body);
    const user = await User.findOne({ email }).select('+passwordHash').lean();
    // Same message whether the email or the password is wrong, so accounts can't be enumerated.
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      throw unauthorized('Email or password is incorrect');
    }
    res.json({
      data: {
        token: signToken(user._id, config.jwtSecret, config.jwtExpiresIn),
        user: { id: user._id, name: user.name, email: user.email },
      },
    });
  });

  router.get('/me', authenticate(config.jwtSecret), async (req, res) => {
    const user = await User.findById(auth(req).userId ?? auth(req).projectId).lean();
    if (!user) throw unauthorized();
    res.json({ data: { id: user._id, name: user.name, email: user.email } });
  });

  return router;
}
