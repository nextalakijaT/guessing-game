const { v4: uuidv4 } = require('uuid');

const sessions = {};

function createSession(socketId, playerName) {
  const sessionId = uuidv4();

  sessions[sessionId] = {
    sessionId,
    status: 'waiting',
    gameMaster: socketId,
    question: null,
    answer: null,
    winner: null,
    timer: null,
    players: {
      [socketId]: {
        name: playerName,
        score: 0,
        attempts: 0,
        hasGuessed: false
      }
    }
  };

  return sessions[sessionId];
}

function getSession(sessionId) {
  return sessions[sessionId] || null;
}

function deleteSession(sessionId) {
  delete sessions[sessionId];
}

function getScores(session) {
  return Object.values(session.players).map(p => ({
    name: p.name,
    score: p.score
  }));
}

function findSessionBySocketId(socketId) {
  return Object.values(sessions).find(s => s.players[socketId]) || null;
}

module.exports = {
  sessions,
  createSession,
  getSession,
  deleteSession,
  getScores,
  findSessionBySocketId
};
