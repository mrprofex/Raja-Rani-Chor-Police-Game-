import React, { useEffect, useMemo, useRef, useState } from 'react';
import confetti from 'canvas-confetti';
import { Crown, Shield, ShieldAlert, WifiOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { saveMatchSummaryToFirestore, auth } from '../lib/firebase';
import { soundEngine } from '../lib/sound';
import { ROYAL_ASSETS } from '../lib/assets';
import { ROLE_LABELS, type PublicGameState } from '../../shared/gameTypes';
import { CountdownTimer, InteractiveRoleCard } from '../components/PlayingCards';
import { ScoreboardTable, WinnerPodium } from '../components/ScoreboardTable';
import { LeaveGameDialog, RoyalButton, SoundController } from '../components/RoyalPrimitives';

export function GameTablePage({
  game,
  onGameChange,
  onExitToDashboard,
  onViewMatchDetails,
}: {
  game: PublicGameState;
  onGameChange: (next: PublicGameState) => void;
  onExitToDashboard: () => void;
  onViewMatchDetails: (matchId: string) => void;
}) {
  const { user, authProvider } = useAuth();
  const { emitAck } = useSocket();
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [clockOffset, setClockOffset] = useState(0);
  const [pendingGuessUserId, setPendingGuessUserId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [backdropFailed, setBackdropFailed] = useState(false);
  const [shuffleActive, setShuffleActive] = useState(false);
  const [suspenseActive, setSuspenseActive] = useState(false);

  const prevPhaseRef = useRef<string>('');
  const prevRoundRef = useRef<number>(0);
  const lastTickSecRef = useRef<number>(-1);
  const savedFirestoreMatchRef = useRef<string | null>(null);

  // Compute server-to-client clock offset whenever authoritative state arrives
  useEffect(() => {
    setClockOffset(game.serverTime - Date.now());
  }, [game.serverTime]);

  // Smooth local display ticker driven by server deadlineAt timestamp
  useEffect(() => {
    if (!game.deadlineAt || game.phase === 'COMPLETED') return;
    const id = window.setInterval(() => setNowTick(Date.now()), 200);
    return () => window.clearInterval(id);
  }, [game.deadlineAt, game.phase]);

  const remainingSeconds = useMemo(() => {
    if (!game.deadlineAt) return 0;
    const serverNow = nowTick + clockOffset;
    return Math.max(0, Math.ceil((game.deadlineAt - serverNow) / 1000));
  }, [game.deadlineAt, nowTick, clockOffset]);

  // Synchronized audio effects + shuffle/suspense visuals + celebratory confetti
  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let shuffleTimer: number | undefined;
    let suspenseTimer: number | undefined;
    let winnerTimer: number | undefined;

    if (game.currentRound !== prevRoundRef.current && game.phase === 'CARD_SELECTION') {
      soundEngine.play('cardShuffle');
      prevRoundRef.current = game.currentRound;
      setPendingGuessUserId(null);
      if (!prefersReduced) {
        setShuffleActive(true);
        shuffleTimer = window.setTimeout(() => setShuffleActive(false), 950);
      }
    }

    if (game.phase !== prevPhaseRef.current) {
      prevPhaseRef.current = game.phase;
      if (game.phase === 'RAJA_REVEAL') {
        soundEngine.play('rajaReveal');
        if (!prefersReduced) {
          setSuspenseActive(true);
          suspenseTimer = window.setTimeout(() => setSuspenseActive(false), 380);
        }
      } else if (game.phase === 'POLICE_REVEAL') {
        soundEngine.play('policeReveal');
        if (!prefersReduced) {
          setSuspenseActive(true);
          suspenseTimer = window.setTimeout(() => setSuspenseActive(false), 380);
        }
      } else if (game.phase === 'RESULT_REVEAL' && game.roundResult) {
        if (!prefersReduced) {
          setSuspenseActive(true);
          suspenseTimer = window.setTimeout(() => setSuspenseActive(false), 360);
        }
        if (game.roundResult.guessCorrect) {
          soundEngine.play('correctGuess');
          if (!prefersReduced) {
            confetti({
              particleCount: 105,
              spread: 80,
              origin: { y: 0.55 },
              colors: ['#f5c84c', '#10b981', '#fff6dc', '#fde68a'],
            });
          }
        } else {
          soundEngine.play('wrongGuess');
        }
      } else if (game.phase === 'SCOREBOARD') {
        soundEngine.play('scoreGain');
        // Subtle gold particle burst for major score events (+1000 / +800)
        if (!prefersReduced) {
          confetti({
            particleCount: 42,
            spread: 60,
            scalar: 0.85,
            origin: { y: 0.62 },
            colors: ['#f5c84c', '#fde68a', '#fbbf24'],
          });
        }
      } else if (game.phase === 'COMPLETED') {
        soundEngine.play('winner');
        if (!prefersReduced) {
          confetti({
            particleCount: 130,
            spread: 95,
            origin: { y: 0.45 },
            colors: ['#f5c84c', '#fde68a', '#dc2626', '#10b981'],
          });
          winnerTimer = window.setTimeout(() => {
            confetti({
              particleCount: 85,
              angle: 60,
              spread: 65,
              origin: { x: 0.1, y: 0.6 },
              colors: ['#f5c84c', '#fde68a', '#ffffff'],
            });
            confetti({
              particleCount: 85,
              angle: 120,
              spread: 65,
              origin: { x: 0.9, y: 0.6 },
              colors: ['#f5c84c', '#fde68a', '#ffffff'],
            });
          }, 420);
        }
      }
    }

    return () => {
      if (shuffleTimer) window.clearTimeout(shuffleTimer);
      if (suspenseTimer) window.clearTimeout(suspenseTimer);
      if (winnerTimer) window.clearTimeout(winnerTimer);
    };
  }, [game.phase, game.currentRound, game.roundResult]);

  // Countdown tick audio during CARD_SELECTION
  useEffect(() => {
    if (game.phase !== 'CARD_SELECTION') {
      lastTickSecRef.current = -1;
      return;
    }
    if (remainingSeconds > 0 && remainingSeconds <= 15 && remainingSeconds !== lastTickSecRef.current) {
      lastTickSecRef.current = remainingSeconds;
      if (remainingSeconds <= 5) {
        soundEngine.play('tickWarning');
      } else {
        soundEngine.play('tick');
      }
    }
  }, [game.phase, remainingSeconds]);

  // Sync completed match summary to Firestore for Google-signed-in player (once per match)
  useEffect(() => {
    if (
      game.phase === 'COMPLETED' &&
      authProvider === 'firebase' &&
      auth.currentUser &&
      user &&
      savedFirestoreMatchRef.current !== game.matchId
    ) {
      savedFirestoreMatchRef.current = game.matchId;
      const me = game.players.find((p) => p.userId === user.id);
      const winner = [...game.players].sort((a, b) => (a.finalRank ?? 99) - (b.finalRank ?? 99))[0];
      if (me) {
        saveMatchSummaryToFirestore({
          matchId: game.matchId,
          userId: user.id,
          roomCode: game.roomCode,
          displayName: me.displayName,
          playerCount: game.players.length,
          totalRounds: game.totalRounds,
          finalScore: me.totalScore,
          finalRank: me.finalRank ?? 1,
          winnerName: winner?.displayName || 'Winner',
          durationSec: game.durationSec,
        }).catch(() => {});
      }
    }
  }, [game, authProvider, user]);

  // Safe browser-back / tab-close guard (never removes player membership!)
  useEffect(() => {
    if (game.phase === 'COMPLETED') return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [game.phase]);

  const amRaja = game.rajaUserId === user?.id;
  const amPolice = game.policeUserId === user?.id;
  const rajaPlayer = game.players.find((p) => p.userId === game.rajaUserId);
  const policePlayer = game.players.find((p) => p.userId === game.policeUserId);
  const progressPct = Math.min(100, Math.round((game.currentRound / game.totalRounds) * 100));

  const pendingTargetPlayer = pendingGuessUserId
    ? game.players.find((p) => p.userId === pendingGuessUserId)
    : null;

  const handleSelectCard = async (slotIndex: number) => {
    if (game.myCardSlot !== null || busy) return;
    soundEngine.unlock();
    setError('');
    setBusy(true);
    try {
      await emitAck('game:select-card', { matchId: game.matchId, slotIndex });
      soundEngine.play('cardFlip');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleRajaContinue = async () => {
    soundEngine.unlock();
    setError('');
    setBusy(true);
    try {
      await emitAck('game:continue-raja-phase', { matchId: game.matchId });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmGuess = async () => {
    if (!pendingGuessUserId || busy) return;
    soundEngine.unlock();
    setError('');
    setBusy(true);
    try {
      await emitAck('game:submit-guess', {
        matchId: game.matchId,
        targetUserId: pendingGuessUserId,
      });
      setPendingGuessUserId(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handlePlayAgain = async () => {
    setError('');
    setBusy(true);
    try {
      await emitAck('game:play-again', { matchId: game.matchId });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmLeave = async () => {
    setBusy(true);
    try {
      await emitAck('room:leave', { roomId: game.roomId });
    } catch {
      // ignore if disconnected
    }
    setLeaveOpen(false);
    setBusy(false);
    onExitToDashboard();
  };

  return (
    <div className="relative min-h-screen w-full overflow-x-clip bg-[#060b16] text-[#f5ecd6]">
      {/* Table Backdrop */}
      {!backdropFailed && (
        <img
          src={ROYAL_ASSETS.tableBackdrop}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setBackdropFailed(true)}
          className="pointer-events-none fixed inset-0 h-full w-full object-cover opacity-40"
        />
      )}
      <div className="pointer-events-none fixed inset-0 bg-gradient-to-b from-[#060b16]/85 via-[#060b16]/55 to-[#060b16]/90" />

      {/* Compact Sticky Top Game HUD */}
      <header className="sticky top-0 z-50 w-full border-b border-[#d4af37]/25 bg-[#060b16] pt-[env(safe-area-inset-top,0px)] shadow-[0_6px_24px_rgba(0,0,0,0.45)]">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-2 pl-[max(0.75rem,env(safe-area-inset-left,0px))] pr-[max(0.75rem,env(safe-area-inset-right,0px))] sm:gap-4 sm:px-6">
          <div className="min-w-0 flex-1 sm:flex-initial">
            <div className="flex items-center gap-1.5 text-[11px] font-mono font-bold text-[#f5c84c] tabular-nums sm:gap-2 sm:text-xs">
              <span className="whitespace-nowrap">R{game.currentRound}/{game.totalRounds}</span>
              <span aria-hidden="true" className="hidden text-[#8a7c5a] min-[380px]:inline">·</span>
              <span className="hidden truncate text-[#cbb98a] min-[380px]:inline">ROOM {game.roomCode}</span>
            </div>
            <div className="mt-1 h-1 w-24 overflow-hidden rounded-full bg-[#1a243d] min-[400px]:w-32 sm:w-48">
              <div
                className="h-full bg-[#f5c84c] transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
            {game.myRole && (
              <div className="hidden sm:flex items-center gap-1.5 rounded-lg border border-[#d4af37]/30 bg-[#0d1629] px-3 py-1.5 text-xs">
                <span className="text-[#a8966b]">Your Role:</span>
                <span className="font-royal font-bold text-[#f5c84c]">
                  {ROLE_LABELS[game.myRole]}
                </span>
              </div>
            )}
            <SoundController compact />
            <RoyalButton
              variant="crimson"
              size="sm"
              className="!min-h-[36px] !px-2.5 text-xs sm:!px-3.5"
              onClick={() => setLeaveOpen(true)}
            >
              Leave
            </RoyalButton>
          </div>
        </div>
      </header>

      {/* Main Playfield */}
      <main className="relative z-10 mx-auto flex min-h-[calc(100vh-4rem)] max-w-6xl flex-col items-center justify-center px-4 py-6 sm:px-6">
        {error && (
          <div className="mb-4 w-full max-w-xl rounded-xl border border-[#ef4444]/50 bg-[#3a0d12]/85 px-4 py-2.5 text-center text-xs text-[#fecaca]">
            {error}
          </div>
        )}

        {/* Phase Player Status Ribbon */}
        {game.phase !== 'COMPLETED' && (
          <div className="mb-5 flex w-full max-w-4xl flex-wrap items-center justify-center gap-2 text-xs sm:mb-6 sm:gap-3">
            {game.players.map((p) => (
              <div
                key={p.userId}
                className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 ${
                  p.userId === user?.id
                    ? 'border-[#f5c84c]/60 bg-[#14203a]'
                    : 'border-[#d4af37]/20 bg-[#0b1324]/85'
                }`}
              >
                {!p.connected && <WifiOff className="h-3 w-3 text-[#f87171]" />}
                <span className="max-w-[100px] truncate font-medium text-[#fff6dc]">
                  {p.displayName}
                </span>
                <span className="font-mono font-semibold text-[#f5c84c] tabular-nums">
                  {p.totalScore.toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* PHASE 1: CARD_SELECTION (15s timer) */}
        {game.phase === 'CARD_SELECTION' && (
          <div className="animate-phase-enter flex w-full flex-col items-center">
            <div className="mb-6 flex flex-col items-center text-center">
              <CountdownTimer seconds={remainingSeconds} total={15} />
              <h2 className="font-royal mt-4 text-2xl sm:text-3xl font-bold text-[#f5c84c]">
                {game.myCardSlot === null ? 'Select Your Royal Card' : 'Waiting for Other Players'}
              </h2>
              <p className="mt-1 text-sm text-[#cbb98a]">
                {game.myCardSlot === null
                  ? 'Tap one sealed card before time runs out.'
                  : game.myAutoAssigned
                    ? `Time expired — you were automatically assigned ${game.myRole ? ROLE_LABELS[game.myRole] : 'a card'}.`
                    : `You privately drew ${game.myRole ? ROLE_LABELS[game.myRole] : 'your card'}. Other players cannot see your role.`}
              </p>
            </div>

            <div
              className={`grid w-full max-w-4xl justify-items-center gap-4 sm:gap-5 ${
                game.maxPlayers === 4
                  ? 'grid-cols-2 sm:grid-cols-4'
                  : game.maxPlayers === 5
                    ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5'
                    : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6'
              }`}
            >
              {game.cardSlots.map((slot) => {
                const isMine = slot.claimedByUserId === user?.id;
                const taken = slot.claimedByUserId !== null;
                return (
                  <InteractiveRoleCard
                    key={slot.slotIndex}
                    slotIndex={slot.slotIndex}
                    claimedByName={slot.claimedByName}
                    isMine={isMine}
                    autoAssigned={isMine && game.myAutoAssigned}
                    isRevealed={isMine && Boolean(slot.revealedRole)}
                    revealedRole={isMine ? slot.revealedRole : null}
                    selectable={!taken && game.myCardSlot === null}
                    disabled={taken || game.myCardSlot !== null || busy}
                    shuffleDeal={shuffleActive}
                    onClick={
                      !taken && game.myCardSlot === null
                        ? () => handleSelectCard(slot.slotIndex)
                        : undefined
                    }
                  />
                );
              })}
            </div>
          </div>
        )}

        {/* PHASE 2: RAJA_REVEAL */}
        {game.phase === 'RAJA_REVEAL' && (
          <div className="animate-phase-enter flex w-full max-w-3xl flex-col items-center text-center">
            <Crown className="mb-2 h-10 w-10 text-[#f5c84c]" />
            <h2 className="font-royal text-3xl sm:text-4xl font-bold text-[#f5c84c]">
              RAJA HAS BEEN REVEALED!
            </h2>
            <p className="mt-2 text-lg font-semibold text-[#fff6dc]">
              {rajaPlayer?.displayName || 'The King'} holds the Crown
            </p>
            <blockquote className="mt-4 rounded-xl border border-[#f5c84c]/40 bg-[#2b1e07]/85 px-6 py-4 font-royal text-xl sm:text-2xl font-bold text-[#fde68a] shadow-2xl">
              “Police! Police! Chor ko pakdo!”
            </blockquote>

            <div className="my-7 flex justify-center w-full">
              <div className="w-44 sm:w-52">
                <InteractiveRoleCard
                  isRevealed
                  revealedRole="RAJA"
                  topLeftName={rajaPlayer?.displayName || 'Raja'}
                  suspense={suspenseActive}
                  disabled
                />
              </div>
            </div>

            {amRaja ? (
              <RoyalButton size="lg" onClick={handleRajaContinue} loading={busy}>
                Continue to Police Reveal
              </RoyalButton>
            ) : (
              <p className="text-sm text-[#cbb98a]">
                Waiting for Raja ({rajaPlayer?.displayName}) to summon the Police…
              </p>
            )}
          </div>
        )}

        {/* PHASE 3: POLICE_REVEAL */}
        {game.phase === 'POLICE_REVEAL' && (
          <div className="animate-phase-enter flex w-full max-w-3xl flex-col items-center text-center">
            <Shield className="mb-2 h-10 w-10 text-[#60a5fa]" />
            <h2 className="font-royal text-3xl sm:text-4xl font-bold text-[#93c5fd]">
              {policePlayer?.displayName || 'Police'} is the Police!
            </h2>
            <blockquote className="mt-4 rounded-xl border border-[#60a5fa]/40 bg-[#0d1f3a]/90 px-6 py-4 font-royal text-xl sm:text-2xl font-bold text-[#dbeafe]">
              “Ji Maharaj!”
            </blockquote>
            <p className="mt-3 text-sm font-semibold text-[#f5c84c]">
              {amPolice ? 'Find the Chor!' : 'The Police is preparing to inspect suspects…'}
            </p>

            <div className="mt-7 flex justify-center gap-6">
              <div className="w-40 sm:w-48">
                <InteractiveRoleCard
                  isRevealed
                  revealedRole="POLICE"
                  topLeftName={policePlayer?.displayName || 'Police'}
                  suspense={suspenseActive}
                  disabled
                />
              </div>
            </div>
          </div>
        )}

        {/* PHASE 4: POLICE_GUESS */}
        {game.phase === 'POLICE_GUESS' && (
          <div className="animate-phase-enter flex w-full flex-col items-center">
            <div className="mb-6 text-center">
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#93c5fd]">
                <ShieldAlert className="h-4 w-4" />
                <span>Police: {policePlayer?.displayName}</span>
              </div>
              <h2 className="font-royal mt-1 text-2xl sm:text-3xl font-bold text-[#f5c84c]">
                {amPolice ? 'Find the Chor!' : `${policePlayer?.displayName} is Choosing the Chor…`}
              </h2>
              <p className="mt-1 text-sm text-[#cbb98a]">
                {amPolice
                  ? 'Select one hidden suspect card below. You cannot select yourself or the Raja.'
                  : 'Only the Police can submit the final accusation.'}
              </p>
            </div>

            <div className="grid w-full max-w-4xl grid-cols-2 justify-items-center gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {game.players
                .filter((p) => p.userId !== game.rajaUserId && p.userId !== game.policeUserId)
                .map((suspect) => {
                  const isMe = suspect.userId === user?.id;
                  const revealMyOwn = isMe && Boolean(game.myRole);
                  return (
                    <InteractiveRoleCard
                      key={suspect.userId}
                      topLeftName={suspect.displayName}
                      isRevealed={revealMyOwn}
                      revealedRole={revealMyOwn ? game.myRole : null}
                      selectable={amPolice}
                      selectedTarget={pendingGuessUserId === suspect.userId}
                      disabled={!amPolice || busy}
                      onClick={
                        amPolice ? () => setPendingGuessUserId(suspect.userId) : undefined
                      }
                    />
                  );
                })}
            </div>

            {/* Revealed Raja & Police mini-row */}
            <div className="mt-7 flex flex-wrap items-center justify-center gap-4 text-xs text-[#cbb98a]">
              <span>
                Raja: <strong className="text-[#f5c84c]">{rajaPlayer?.displayName}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Police: <strong className="text-[#93c5fd]">{policePlayer?.displayName}</strong>
              </span>
            </div>
          </div>
        )}

        {/* PHASE 5: RESULT_REVEAL */}
        {game.phase === 'RESULT_REVEAL' && game.roundResult && (
          <div className="animate-phase-enter flex w-full flex-col items-center text-center">
            <h2
              className={`font-royal text-3xl sm:text-5xl font-bold tracking-wide ${
                game.roundResult.guessCorrect
                  ? 'animate-correct-pop text-[#34d399]'
                  : 'animate-wrong-shake text-[#f87171]'
              }`}
            >
              {game.roundResult.guessCorrect ? 'SAHI PAKDE!' : 'GALAT PAKDE!'}
            </h2>
            <p className="mt-2 font-royal text-xl sm:text-2xl font-semibold text-[#fff6dc]">
              Chor {game.roundResult.actualChorName} hai!
            </p>
            <p className="mt-1 text-sm text-[#cbb98a]">
              {game.roundResult.policeName} selected {game.roundResult.selectedName}
              {!game.roundResult.guessCorrect && ' · Police & Chor exchanged points!'}
            </p>

            <div
              className={`mt-8 grid w-full max-w-5xl justify-items-center gap-4 ${
                game.maxPlayers === 4
                  ? 'grid-cols-2 sm:grid-cols-4'
                  : game.maxPlayers === 5
                    ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5'
                    : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6'
              }`}
            >
              {game.roundResult.entries.map((entry) => (
                <div key={entry.userId} className="flex w-full max-w-[175px] flex-col items-center">
                  <InteractiveRoleCard
                    topLeftName={entry.displayName}
                    isRevealed
                    revealedRole={entry.role}
                    suspense={suspenseActive}
                    disabled
                  />
                  <div
                    className={`animate-float-score mt-2 font-mono text-base font-bold tabular-nums ${
                      entry.roundPoints >= 800
                        ? 'text-[#f5c84c]'
                        : entry.roundPoints > 0
                          ? 'text-[#34d399]'
                          : 'text-[#f87171]'
                    }`}
                  >
                    +{entry.roundPoints}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* PHASE 6: SCOREBOARD */}
        {game.phase === 'SCOREBOARD' && game.roundResult && (
          <div className="animate-phase-enter flex w-full flex-col items-center">
            <ScoreboardTable
              roundResult={game.roundResult}
              autoAdvanceSeconds={remainingSeconds}
            />
          </div>
        )}

        {/* PHASE 7: COMPLETED FINAL RESULTS */}
        {game.phase === 'COMPLETED' && (
          <WinnerPodium
            players={game.players}
            totalRounds={game.totalRounds}
            durationSec={game.durationSec}
            playAgainVotes={game.playAgainVotes}
            myUserId={user?.id || ''}
            onPlayAgain={handlePlayAgain}
            onReturnDashboard={onExitToDashboard}
            onViewDetails={() => onViewMatchDetails(game.matchId)}
          />
        )}
      </main>

      {/* Police Guess Confirmation Modal */}
      {pendingTargetPlayer && game.phase === 'POLICE_GUESS' && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-[#f5c84c]/50 bg-[#0b1324] p-5 text-center shadow-2xl sm:p-6">
            <ShieldAlert className="mx-auto mb-3 h-9 w-9 text-[#f5c84c]" />
            <h3 className="font-royal text-xl font-bold text-[#fff6dc]">Confirm Accusation</h3>
            <p className="mt-2 text-sm text-[#cbb98a]">
              Are you sure you want to select{' '}
              <strong className="text-[#f5c84c]">{pendingTargetPlayer.displayName}</strong> as the
              Chor?
            </p>
            <div className="mt-6 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-center">
              <RoyalButton
                variant="ghost"
                onClick={() => setPendingGuessUserId(null)}
                disabled={busy}
              >
                Cancel
              </RoyalButton>
              <RoyalButton onClick={handleConfirmGuess} loading={busy}>
                Confirm Guess
              </RoyalButton>
            </div>
          </div>
        </div>
      )}

      <LeaveGameDialog
        open={leaveOpen}
        onStay={() => setLeaveOpen(false)}
        onLeave={handleConfirmLeave}
        busy={busy}
      />
    </div>
  );
}
