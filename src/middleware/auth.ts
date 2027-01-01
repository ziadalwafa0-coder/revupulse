import { Request, Response, NextFunction } from 'express';
import { adminAuth } from '../lib/firebase-admin.ts';
import { DecodedIdToken } from 'firebase-admin/auth';
import {
  DEFAULT_DEMO_EMAIL,
  DEFAULT_DEMO_UID,
  getOrCreateUserWithSubscription,
} from '../db/repository.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  dbUser?: {
    id: number;
    uid: string;
    email: string;
    name: string | null;
    apiKeyPrefix: string | null;
  };
}

/**
 * Strictly verifies Firebase ID Token for protected Firebase Auth endpoints.
 */
export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing token' });
  }

  const token = authHeader.split('Bearer ')[1];
  try {
    const decodedToken = await adminAuth.verifyIdToken(token);
    req.user = decodedToken;
    const synced = await getOrCreateUserWithSubscription(
      decodedToken.uid,
      decodedToken.email || DEFAULT_DEMO_EMAIL,
      decodedToken.name
    );
    req.dbUser = synced.user;
    next();
  } catch (error) {
    console.error('Error verifying Firebase ID token:', error);
    return res.status(401).json({ error: 'Unauthorized: Invalid token' });
  }
};

/**
 * Resolves either a verified Firebase ID token OR falls back to the sandbox workspace account
 * so the zero-friction URL-only extraction flow works immediately out of the box in preview.
 */
export const resolveWorkspaceUser = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.split('Bearer ')[1];
    try {
      const decodedToken = await adminAuth.verifyIdToken(token);
      req.user = decodedToken;
      const synced = await getOrCreateUserWithSubscription(
        decodedToken.uid,
        decodedToken.email || DEFAULT_DEMO_EMAIL,
        decodedToken.name
      );
      req.dbUser = synced.user;
      return next();
    } catch {
      // If an invalid bearer token was explicitly provided on a non-strict route, fall through or reject
    }
  }

  try {
    const synced = await getOrCreateUserWithSubscription(
      DEFAULT_DEMO_UID,
      DEFAULT_DEMO_EMAIL,
      'Workspace Architect'
    );
    req.dbUser = synced.user;
    next();
  } catch (error: any) {
    console.error('Error resolving workspace user:', error);
    return res.status(500).json({ error: 'Failed to initialize user session.' });
  }
};
