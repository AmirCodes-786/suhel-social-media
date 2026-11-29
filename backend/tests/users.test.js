import request from 'supertest';
import app from '../src/app.js';
import { setupTestDB } from './setup.js';

setupTestDB();

describe('Users Endpoints', () => {
  let tokenAlice, tokenBob, alice, bob;

  beforeEach(async () => {
    const resA = await request(app).post('/api/auth/register').send({
      email: 'alice@vibehub.com',
      username: 'alice',
      password: 'Password123!',
      first_name: 'Alice',
      last_name: 'Wonder',
    });
    tokenAlice = resA.body.token;
    alice = resA.body.user;

    const resB = await request(app).post('/api/auth/register').send({
      email: 'bob@vibehub.com',
      username: 'bob',
      password: 'Password123!',
      first_name: 'Bob',
      last_name: 'Builder',
    });
    tokenBob = resB.body.token;
    bob = resB.body.user;
  });

  it('should retrieve current user via /api/users/me/', async () => {
    const res = await request(app)
      .get('/api/users/me/')
      .set('Authorization', `Bearer ${tokenAlice}`);

    expect(res.status).toBe(200);
    expect(res.body.username).toBe('alice');
    expect(res.body.followers_count).toBe(0);
    expect(res.body.following_count).toBe(0);
  });

  it('should update user bio and location via /api/users/me/', async () => {
    const res = await request(app)
      .patch('/api/users/me/')
      .set('Authorization', `Bearer ${tokenAlice}`)
      .send({
        bio: 'Updated bio here!',
        location: 'California',
      });

    expect(res.status).toBe(200);
    expect(res.body.profile.bio).toBe('Updated bio here!');
    expect(res.body.profile.location).toBe('California');
  });

  it('should retrieve user profile by username', async () => {
    const res = await request(app)
      .get('/api/users/bob/')
      .set('Authorization', `Bearer ${tokenAlice}`);

    expect(res.status).toBe(200);
    expect(res.body.username).toBe('bob');
    expect(res.body.is_following).toBe(false);
  });

  it('should toggle follow and unfollow', async () => {
    // Follow bob
    const followRes = await request(app)
      .post('/api/users/bob/follow/')
      .set('Authorization', `Bearer ${tokenAlice}`);

    expect(followRes.status).toBe(200);
    expect(followRes.body.is_following).toBe(true);

    // Verify followers list of bob
    const followersRes = await request(app)
      .get('/api/users/bob/followers/')
      .set('Authorization', `Bearer ${tokenAlice}`);
    expect(followersRes.status).toBe(200);
    expect(followersRes.body.length).toBe(1);
    expect(followersRes.body[0].username).toBe('alice');

    // Unfollow bob
    const unfollowRes = await request(app)
      .post('/api/users/bob/follow/')
      .set('Authorization', `Bearer ${tokenAlice}`);
    expect(unfollowRes.status).toBe(200);
    expect(unfollowRes.body.is_following).toBe(false);
  });

  it('should search users by query', async () => {
    const res = await request(app)
      .get('/api/users/search/?q=bob')
      .set('Authorization', `Bearer ${tokenAlice}`);

    expect(res.status).toBe(200);
    expect(res.body.length).toBe(1);
    expect(res.body[0].username).toBe('bob');
  });

  it('should return creator suggestions excluding self and followed', async () => {
    const res = await request(app)
      .get('/api/users/suggestions/')
      .set('Authorization', `Bearer ${tokenAlice}`);

    expect(res.status).toBe(200);
    expect(res.body.length).toBe(1);
    expect(res.body[0].username).toBe('bob');
  });

  it('should resolve profile, posts, followers, and following consistently by username, user id, and me', async () => {
    await request(app)
      .post('/api/users/bob/follow/')
      .set('Authorization', `Bearer ${tokenAlice}`);

    await request(app)
      .post('/api/posts/')
      .set('Authorization', `Bearer ${tokenBob}`)
      .send({ content: 'Hello from Bob' });

    const [byIdProfile, byMeProfile, byIdPosts, byMePosts, byIdFollowers, byMeFollowing] =
      await Promise.all([
        request(app).get(`/api/users/${bob.id}/`).set('Authorization', `Bearer ${tokenAlice}`),
        request(app).get('/api/users/me/').set('Authorization', `Bearer ${tokenBob}`),
        request(app).get(`/api/posts/user/${bob.id}/`).set('Authorization', `Bearer ${tokenAlice}`),
        request(app).get('/api/posts/user/me/').set('Authorization', `Bearer ${tokenBob}`),
        request(app).get(`/api/users/${bob.id}/followers/`).set('Authorization', `Bearer ${tokenAlice}`),
        request(app).get('/api/users/me/following/').set('Authorization', `Bearer ${tokenAlice}`),
      ]);

    expect(byIdProfile.status).toBe(200);
    expect(byIdProfile.body.username).toBe('bob');
    expect(byMeProfile.status).toBe(200);
    expect(byMeProfile.body.id).toBe(bob.id);

    expect(byIdPosts.status).toBe(200);
    expect(byIdPosts.body.length).toBe(1);
    expect(byIdPosts.body[0].content).toBe('Hello from Bob');

    expect(byMePosts.status).toBe(200);
    expect(byMePosts.body.length).toBe(1);

    expect(byIdFollowers.status).toBe(200);
    expect(byIdFollowers.body[0].username).toBe('alice');

    expect(byMeFollowing.status).toBe(200);
    expect(byMeFollowing.body[0].username).toBe('bob');
  });

  it('should handle username changes cleanly across /me, new username, and user id', async () => {
    await request(app)
      .post('/api/posts/')
      .set('Authorization', `Bearer ${tokenAlice}`)
      .send({ content: 'Post before rename' });

    const updateRes = await request(app)
      .patch('/api/users/me/')
      .set('Authorization', `Bearer ${tokenAlice}`)
      .send({ username: 'alice_renamed' });

    expect(updateRes.status).toBe(200);
    expect(updateRes.body.username).toBe('alice_renamed');

    const [oldRes, newRes, idRes, postsByIdRes] = await Promise.all([
      request(app).get('/api/users/alice/').set('Authorization', `Bearer ${tokenBob}`),
      request(app).get('/api/users/alice_renamed/').set('Authorization', `Bearer ${tokenBob}`),
      request(app).get(`/api/users/${alice.id}/`).set('Authorization', `Bearer ${tokenBob}`),
      request(app).get(`/api/posts/user/${alice.id}/`).set('Authorization', `Bearer ${tokenBob}`),
    ]);

    expect(oldRes.status).toBe(404);
    expect(newRes.status).toBe(200);
    expect(newRes.body.id).toBe(alice.id);
    expect(idRes.status).toBe(200);
    expect(idRes.body.username).toBe('alice_renamed');
    expect(postsByIdRes.status).toBe(200);
    expect(postsByIdRes.body.length).toBe(1);
  });

  it('should return 404 for undefined, null, or nonexistent identifiers', async () => {
    const [undefRes, nullRes, missingPostsRes] = await Promise.all([
      request(app).get('/api/users/undefined/').set('Authorization', `Bearer ${tokenAlice}`),
      request(app).get('/api/users/null/').set('Authorization', `Bearer ${tokenAlice}`),
      request(app).get('/api/posts/user/nonexistent_user_xyz/').set('Authorization', `Bearer ${tokenAlice}`),
    ]);

    expect(undefRes.status).toBe(404);
    expect(nullRes.status).toBe(404);
    expect(missingPostsRes.status).toBe(404);
  });
});
