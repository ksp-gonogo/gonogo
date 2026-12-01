using System;
using System.Collections.Generic;
using System.Threading;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// The two opt-ins that take the game's frame out of a command's round
    /// trip: a command whose handler runs on a worker thread
    /// (<see cref="CommandDeclaration.OffMainThread"/>), and a channel whose
    /// published values are sent as they are published
    /// (<see cref="ChannelDeclaration.SentAtOnce"/>).
    /// </summary>
    public sealed partial class ChannelEngine
    {
        /// <summary>The commands declared <see cref="CommandDeclaration.OffMainThread"/>. Written while Uplinks register, read by the Courier afterwards.</summary>
        private readonly HashSet<string> _offMainThreadCommands = new HashSet<string>(StringComparer.Ordinal);

        private readonly object _workerGate = new object();
        private readonly Queue<MainThreadCommand> _workerQueue = new Queue<MainThreadCommand>();
        private Thread? _workerThread;
        private bool _workerStopping;

        /// <summary>How long <see cref="Stop"/> waits for the command worker to end, which a handler still running holds up.</summary>
        internal TimeSpan CommandWorkerStopDeadline { get; set; } = TimeSpan.FromSeconds(1);

        /// <summary>Test-only: whether the command worker's thread is running.</summary>
        internal bool CommandWorkerAliveForTests
        {
            get
            {
                lock (_workerGate)
                {
                    return _workerThread != null && _workerThread.IsAlive;
                }
            }
        }

        /// <summary>
        /// Why <paramref name="channel"/> cannot be sent at once, as a refusal
        /// reason, or null when it does not ask to be or may be.
        /// </summary>
        private static string? SentAtOnceContradiction(string what, ChannelDeclaration channel)
        {
            if (!channel.SentAtOnce)
            {
                return null;
            }
            if (channel.Delay == DelayRole.TrueNow
                && !channel.PerVesselNode
                && !channel.PerLensNode
                && !channel.FollowsActiveCraft
                && !channel.HeldAtHome
                && !channel.KeptAtHome
                && !channel.Addressed)
            {
                return null;
            }
            return what + " declares SentAtOnce without DelayRole.TrueNow, or with PerVesselNode, PerLensNode, FollowsActiveCraft,"
                + " HeldAtHome, KeptAtHome or Addressed, which contradict: a value sent at once reaches every command centre as it is"
                + " published, and each of those times it by a signal delay or keeps it for one centre";
        }

        /// <summary>
        /// Why <paramref name="command"/> cannot run off the main thread, as a
        /// refusal reason, or null when it does not ask to or may.
        /// </summary>
        private static string? OffMainThreadContradiction(CommandDeclaration command)
        {
            if (!command.OffMainThread)
            {
                return null;
            }
            var delayed = CommandDelayCatalog.TryGetDelay(command.Command, out var tagged)
                ? tagged == DelayRole.Delayed
                : command.Delay == DelayRole.Delayed;
            var followsActiveVessel = command.FollowsActiveVessel || CommandDelayCatalog.FollowsActiveVessel(command.Command);
            if (!delayed && string.IsNullOrEmpty(command.Subject) && !followsActiveVessel)
            {
                return null;
            }
            return "command \"" + command.Command + "\" declares OffMainThread on a Delayed command, or with a Subject or"
                + " FollowsActiveVessel, which contradict: a command that reaches a craft runs on the game's main thread,"
                + " and a handler off it may touch no game object";
        }

        private bool IsSentAtOnce(string topic) =>
            _channelDeclarations.TryGetValue(topic, out var declaration) && declaration.SentAtOnce;

        /// <summary>
        /// Courier thread: sends what was just recorded on a
        /// <see cref="ChannelDeclaration.SentAtOnce"/> topic to the screens
        /// reading it, without waiting for the clock's next advance. The clock
        /// is not moved, and only this topic's deliveries due by
        /// <paramref name="recordedUt"/> go.
        /// </summary>
        private void HandOverIfSentAtOnce(string topic, double recordedUt)
        {
            if (IsSentAtOnce(topic))
            {
                _courier.HandOverRecorded(NodeFor(topic), topic, recordedUt);
            }
        }

        /// <summary>
        /// Courier thread: queues an undelayed command declared
        /// <see cref="CommandDeclaration.OffMainThread"/> for the worker, which
        /// runs it and hands the outcome back to the Courier to answer as
        /// <see cref="InvokeCommandHandler"/> would have. False for any other
        /// command, which the caller runs as before.
        /// </summary>
        private bool HandToWorker(DispatchCommandJob job)
        {
            if (!_offMainThreadCommands.Contains(job.Command))
            {
                return false;
            }
            var handler = ResolveCommandHandler(job.Command, job.Vantage);
            if (handler == null)
            {
                return false;
            }

            var work = new MainThreadCommand(handler, job.Args);
            work.Finished = () => EnqueueJob(new CourierActionJob(() => Carry(job, Settle(job.Command, work))));
            lock (_workerGate)
            {
                if (!_workerStopping)
                {
                    _workerQueue.Enqueue(work);
                    if (_workerThread == null)
                    {
                        _workerThread = new Thread(CommandWorkerLoop) { IsBackground = true, Name = "Sitrep-ChannelEngine-CommandWorker" };
                        _workerThread.Start();
                    }
                    Monitor.Pulse(_workerGate);
                    return true;
                }
            }
            Carry(job, Fault(job.Command, StoppedBeforeTheWorkerRan()));
            return true;
        }

        private static InvalidOperationException StoppedBeforeTheWorkerRan() =>
            new InvalidOperationException("ChannelEngine stopped before the command executed on its worker thread.");

        private void CommandWorkerLoop()
        {
            while (true)
            {
                MainThreadCommand work;
                lock (_workerGate)
                {
                    while (_workerQueue.Count == 0 && !_workerStopping)
                    {
                        Monitor.Wait(_workerGate);
                    }
                    if (_workerStopping)
                    {
                        return;
                    }
                    work = _workerQueue.Dequeue();
                }

                try
                {
                    work.Result = work.Handler(work.Args);
                }
                catch (Exception ex)
                {
                    work.Captured = System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(ex);
                }
                work.Finished?.Invoke();
            }
        }

        /// <summary>
        /// Refuses every command the worker has not started and tells the
        /// worker to end. A command it is running finishes, and its answer is
        /// dropped with everything else the Courier is handed after it stops.
        /// </summary>
        private void FailQueuedWorkerCommands()
        {
            MainThreadCommand[] left;
            lock (_workerGate)
            {
                _workerStopping = true;
                left = _workerQueue.ToArray();
                _workerQueue.Clear();
                Monitor.PulseAll(_workerGate);
            }
            foreach (var work in left)
            {
                work.Captured = System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(StoppedBeforeTheWorkerRan());
                work.Finished?.Invoke();
            }
        }

        private void JoinCommandWorker()
        {
            Thread? worker;
            lock (_workerGate)
            {
                worker = _workerThread;
            }
            if (worker == null || worker == Thread.CurrentThread || worker.Join(CommandWorkerStopDeadline))
            {
                return;
            }
            var failure = "command worker thread \"" + worker.Name + "\" did not stop within "
                + CommandWorkerStopDeadline.TotalSeconds.ToString(System.Globalization.CultureInfo.InvariantCulture) + " s";
            lock (_stopFailures)
            {
                _stopFailures.Add(failure);
            }
            LogHost(failure);
        }
    }
}
