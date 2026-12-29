import type express from 'express';
import { track } from '@vercel/analytics/server';

/**
 * Middleware to track API requests with Vercel Web Analytics.
 * Tracks request method, path, status code, and duration for all API endpoints.
 */
export function analyticsMiddleware(
  request: express.Request,
  response: express.Response,
  next: express.NextFunction,
): void {
  const startTime = Date.now();
  const { method, path } = request;

  // Track response after it finishes
  response.on('finish', () => {
    const duration = Date.now() - startTime;
    const { statusCode } = response;

    // Track the API request event asynchronously without blocking
    void track('API Request', {
      method,
      path,
      statusCode,
      duration,
    }).catch(error => {
      // Log analytics errors but don't fail the request
      console.error('Analytics tracking error:', error instanceof Error ? error.message : 'Unknown error');
    });
  });

  next();
}
