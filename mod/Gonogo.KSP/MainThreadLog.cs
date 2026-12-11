using System;
using System.Collections.Generic;
using System.Threading;

namespace Gonogo.KSP
{
    /// <summary>
    /// Hands log lines to a sink on the main thread only. A line written on the
    /// main thread reaches the sink at once, after anything still queued; a line
    /// written on any other thread is queued until <see cref="Drain"/> runs on
    /// the main thread. The queue holds at most <see cref="Capacity"/> lines and
    /// drops the oldest beyond that, reporting how many went in one line of its
    /// own ahead of the rest.
    /// </summary>
    /// <remarks>
    /// Unity's log handler is not safe to reach off the main thread in KSP: once
    /// the player has opened the debug screen, its console subscribes to every
    /// log message, including those raised on other threads, and builds a UI
    /// text line for each on the thread that logged it. Creating a Unity object
    /// off the main thread crashes the game. Until a main thread is bound, every
    /// line goes straight to the sink, as nothing can have started a thread yet.
    /// </remarks>
    public sealed class MainThreadLog<TLevel>
    {
        private readonly Action<TLevel, string> _sink;
        private readonly Func<int, (TLevel Level, string Text)> _droppedLine;
        private readonly Queue<(TLevel Level, string Text)> _pending = new Queue<(TLevel, string)>();
        private readonly object _gate = new object();
        private int _mainThreadId;
        private int _dropped;
        private bool _draining;

        /// <param name="sink">Where each line is finally written; called on the main thread only once one is bound.</param>
        /// <param name="droppedLine">The line that reports how many queued lines were dropped.</param>
        /// <param name="capacity">How many off-thread lines are held before the oldest is dropped.</param>
        public MainThreadLog(Action<TLevel, string> sink, Func<int, (TLevel Level, string Text)> droppedLine, int capacity)
        {
            if (capacity < 1) throw new ArgumentOutOfRangeException(nameof(capacity));
            _sink = sink ?? throw new ArgumentNullException(nameof(sink));
            _droppedLine = droppedLine ?? throw new ArgumentNullException(nameof(droppedLine));
            Capacity = capacity;
        }

        /// <summary>How many off-thread lines are held before the oldest is dropped.</summary>
        public int Capacity { get; }

        /// <summary>How many lines wait for the next <see cref="Drain"/>.</summary>
        public int Pending
        {
            get
            {
                lock (_gate)
                {
                    return _pending.Count;
                }
            }
        }

        /// <summary>Makes the calling thread the main thread, the only one the sink is called from.</summary>
        public void BindMainThread()
        {
            Volatile.Write(ref _mainThreadId, Thread.CurrentThread.ManagedThreadId);
        }

        /// <summary>Clears the bound main thread, so every line goes straight to the sink again.</summary>
        public void Unbind()
        {
            Volatile.Write(ref _mainThreadId, 0);
        }

        /// <summary>True on the bound main thread, or on any thread while none is bound.</summary>
        public bool OnMainThread
        {
            get
            {
                int main = Volatile.Read(ref _mainThreadId);
                return main == 0 || main == Thread.CurrentThread.ManagedThreadId;
            }
        }

        /// <summary>Writes <paramref name="text"/> now on the main thread, or queues it for the next drain on any other.</summary>
        public void Write(TLevel level, string text)
        {
            if (OnMainThread)
            {
                Drain();
                _sink(level, text);
                return;
            }

            lock (_gate)
            {
                if (_pending.Count >= Capacity)
                {
                    _pending.Dequeue();
                    _dropped++;
                }
                _pending.Enqueue((level, text));
            }
        }

        /// <summary>
        /// Writes every queued line to the sink in the order it was written.
        /// Does nothing off the main thread, and nothing when called again from
        /// inside the sink.
        /// </summary>
        public void Drain()
        {
            if (!OnMainThread || _draining)
            {
                return;
            }

            (TLevel Level, string Text)[] lines;
            int dropped;
            lock (_gate)
            {
                if (_pending.Count == 0 && _dropped == 0)
                {
                    return;
                }
                lines = _pending.ToArray();
                _pending.Clear();
                dropped = _dropped;
                _dropped = 0;
            }

            _draining = true;
            try
            {
                if (dropped > 0)
                {
                    var note = _droppedLine(dropped);
                    _sink(note.Level, note.Text);
                }
                foreach (var line in lines)
                {
                    _sink(line.Level, line.Text);
                }
            }
            finally
            {
                _draining = false;
            }
        }
    }
}
