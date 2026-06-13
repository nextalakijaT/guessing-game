const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const {
  createSession,
  getSession,
  deleteSession,
  getScores,
  findSessionBySocketId
} = require('./gameManager');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(express.static(path.join(__dirname, '../client')));

// ── Helper Functions ───────────────────────────────────────────────────────
function endGame(sessionId, reason, winnerId = null) {
  const session = getSession(sessionId);
  if (!session || session.status === 'ended') return;

  clearTimeout(session.timer);
  session.status = 'ended';

  if (reason === 'winner') {
    session.players[winnerId].score += 10;
    session.winner = winnerId;

    io.to(sessionId).emit('game_over', {
      reason: 'winner',
      winner: session.players[winnerId].name,
      answer: session.answer,
      scores: getScores(session)
    });
  } else {
    io.to(sessionId).emit('game_over', {
      reason: 'timeout',
      winner: null,
      answer: session.answer,
      scores: getScores(session)
    });
  }

  rotateGameMaster(sessionId);
}

function rotateGameMaster(sessionId) {
  const session = getSession(sessionId);
  if (!session) return;

  const playerIds = Object.keys(session.players);
  const currentIndex = playerIds.indexOf(session.gameMaster);
  const nextIndex = (currentIndex + 1) % playerIds.length;

  session.gameMaster = playerIds[nextIndex];
  session.question = null;
  session.answer = null;
  session.winner = null;
  session.status = 'waiting';

  Object.values(session.players).forEach(p => {
    p.attempts = 0;
    p.hasGuessed = false;
  });

  io.to(sessionId).emit('new_round', {
    newGameMaster: session.players[session.gameMaster].name,
    scores: getScores(session)
  });
}

// ── Socket Events ──────────────────────────────────────────────────────────
io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  socket.on('create_session', ({ playerName }) => {
    if (!playerName || playerName.trim() === '') {
      return socket.emit('error', 'Player name is required');
    }

    const session = createSession(socket.id, playerName.trim());
    socket.join(session.sessionId);

    socket.emit('session_created', {
      sessionId: session.sessionId,
      playerCount: 1,
      playerNames: [playerName.trim()]
    });

    console.log(`Session created: ${session.sessionId} by ${playerName}`);
  });

  socket.on('join_session', ({ sessionId, playerName }) => {
    if (!playerName || playerName.trim() === '') {
      return socket.emit('error', 'Player name is required');
    }
    if (!sessionId || sessionId.trim() === '') {
      return socket.emit('error', 'Session ID is required');
    }

    const session = getSession(sessionId);

    if (!session) return socket.emit('error', 'Session not found');
    if (session.status === 'in_progress') {
      return socket.emit('error', 'Game already in progress, cannot join');
    }

    const nameTaken = Object.values(session.players)
      .some(p => p.name.toLowerCase() === playerName.trim().toLowerCase());
    if (nameTaken) return socket.emit('error', 'Name already taken in this session');

    session.players[socket.id] = {
      name: playerName.trim(),
      score: 0,
      attempts: 0,
      hasGuessed: false
    };

    socket.join(sessionId);

    const playerCount = Object.keys(session.players).length;
    const playerNames = Object.values(session.players).map(p => p.name);

    socket.emit('session_joined', { sessionId, playerCount, playerNames });
    socket.to(sessionId).emit('player_joined', { name: playerName.trim(), playerCount, playerNames });

    console.log(`${playerName} joined session: ${sessionId}`);
  });

  socket.on('set_question', ({ sessionId, question, answer }) => {
    if (!sessionId) return socket.emit('error', 'Session ID is required');
    if (!question || question.trim() === '') {
      return socket.emit('error', 'Question cannot be empty');
    }
    if (!answer || answer.trim() === '') {
      return socket.emit('error', 'Answer cannot be empty');
    }

    const session = getSession(sessionId);

    if (!session) return socket.emit('error', 'Session not found');
    if (session.gameMaster !== socket.id) {
      return socket.emit('error', 'Only the game master can set the question');
    }
    if (session.status === 'in_progress') {
      return socket.emit('error', 'Cannot change question while game is running');
    }

    session.question = question.trim();
    session.answer = answer.trim();

    io.to(sessionId).emit('question_set', {
      message: 'Game master has set a question! Waiting to start...'
    });

    socket.emit('question_confirmed', {
      question: session.question,
      answer: session.answer
    });

    console.log(`Question set in session ${sessionId}: ${question}`);
  });

  socket.on('start_game', ({ sessionId }) => {
    if (!sessionId) return socket.emit('error', 'Session ID is required');

    const session = getSession(sessionId);

    if (!session) return socket.emit('error', 'Session not found');
    if (session.gameMaster !== socket.id) {
      return socket.emit('error', 'Only the game master can start the game');
    }
    if (session.status === 'in_progress') {
      return socket.emit('error', 'Game is already in progress');
    }
    if (!session.question || !session.answer) {
      return socket.emit('error', 'Set a question and answer before starting');
    }

    const playerCount = Object.keys(session.players).length;
    if (playerCount < 2) {
      return socket.emit('error', 'Need at least 2 players to start');
    }

    session.status = 'in_progress';

    io.to(sessionId).emit('game_started', { question: session.question });

    session.timer = setTimeout(() => {
      endGame(sessionId, 'timeout');
    }, 60000);

    io.to(sessionId).emit('timer_started', { duration: 60 });

    console.log(`Game started in session: ${sessionId}`);
  });

  socket.on('submit_guess', ({ sessionId, guess }) => {
    if (!sessionId) return socket.emit('error', 'Session ID is required');
    if (!guess || guess.trim() === '') {
      return socket.emit('error', 'Guess cannot be empty');
    }

    const session = getSession(sessionId);

    if (!session) return socket.emit('error', 'Session not found');
    if (session.status !== 'in_progress') {
      return socket.emit('error', 'Game is not in progress');
    }

    const player = session.players[socket.id];

    if (!player) return socket.emit('error', 'You are not in this session');
    if (socket.id === session.gameMaster) {
      return socket.emit('error', 'Game master cannot submit a guess');
    }
    if (player.hasGuessed) {
      return socket.emit('error', 'You have used all your attempts');
    }

    player.attempts += 1;
    const isCorrect = guess.trim().toLowerCase() === session.answer.toLowerCase();

    if (isCorrect) {
      player.hasGuessed = true;
      io.to(sessionId).emit('player_guessed', { playerName: player.name, correct: true });
      endGame(sessionId, 'winner', socket.id);
    } else {
      const attemptsLeft = 3 - player.attempts;

      if (attemptsLeft <= 0) {
        player.hasGuessed = true;
        socket.emit('wrong_guess', { attemptsLeft: 0, message: 'You have no attempts remaining' });
        socket.to(sessionId).emit('player_guessed', { playerName: player.name, correct: false, outOfAttempts: true });

        const allOut = Object.entries(session.players)
          .filter(([id]) => id !== session.gameMaster)
          .every(([, p]) => p.hasGuessed);

        if (allOut) endGame(sessionId, 'timeout');
      } else {
        socket.emit('wrong_guess', { attemptsLeft, message: `Wrong! You have ${attemptsLeft} attempt(s) left` });
      }
    }

    console.log(`${player.name} guessed "${guess}" in session ${sessionId}`);
  });

  socket.on('disconnect', () => {
    console.log('User disconnected:', socket.id);

    const session = findSessionBySocketId(socket.id);
    if (!session) return;

    const sessionId = session.sessionId;
    const playerName = session.players[socket.id]?.name;
    const wasGameMaster = session.gameMaster === socket.id;

    delete session.players[socket.id];

    const remainingPlayers = Object.keys(session.players).length;

    if (remainingPlayers === 0) {
      clearTimeout(session.timer);
      deleteSession(sessionId);
      console.log(`Session ${sessionId} deleted — all players left`);
      return;
    }

    io.to(sessionId).emit('player_left', {
      name: playerName,
      playerCount: remainingPlayers,
      playerNames: Object.values(session.players).map(p => p.name)
    });

    if (wasGameMaster) {
      session.gameMaster = Object.keys(session.players)[0];
      io.to(sessionId).emit('new_game_master', {
        name: session.players[session.gameMaster].name
      });
    }

    if (session.status === 'in_progress') {
      const allOut = Object.entries(session.players)
        .filter(([id]) => id !== session.gameMaster)
        .every(([, p]) => p.hasGuessed);

      if (allOut) endGame(sessionId, 'timeout');
    }
  });
});

server.listen(3000, () => console.log('Server running on port 3000'));