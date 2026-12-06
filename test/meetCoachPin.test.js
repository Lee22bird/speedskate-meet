const test = require('node:test');
const assert = require('node:assert/strict');
const { createStaffPin, verifyStaffPin, pinUserFor } = require('../services/meetStaffPins');
const { meetPinRoleFor, hasRole, canEditMeet } = require('../utils/auth');

test('coach staff PIN requires and stays scoped to one team and one meet', () => {
  const meet = { id: 17, registrations: [{ team: 'Team United' }], staffPins: [] };
  assert.throws(() => createStaffPin(meet, { name: 'Coach', role: 'coach' }), /Choose the coach team/);

  const { row, pin } = createStaffPin(meet, { name: 'Coach', role: 'coach', team: 'Team United' });
  assert.equal(row.team, 'Team United');
  assert.equal(verifyStaffPin(meet, pin).id, row.id);

  const user = pinUserFor(meet, row);
  assert.equal(user.team, 'Team United');
  assert.equal(meetPinRoleFor(user, meet), 'coach');
  assert.equal(meetPinRoleFor(user, { id: 18 }), null);
  assert.equal(hasRole(user, 'coach'), false);
});

test('organizer PIN identity can edit only its own meet', () => {
  const meet = { id: 17 };
  const user = { id: 'owner', meetPinMeetId: '17', meetPinRole: 'meet_director' };
  assert.equal(canEditMeet(user, meet), true);
  assert.equal(canEditMeet(user, { id: 18 }), false);
});
