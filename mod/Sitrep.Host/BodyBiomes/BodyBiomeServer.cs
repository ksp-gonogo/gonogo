using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host.BodyBiomes
{
    /// <summary>One body's biome map, ready to send: the frame, or null when the game has no readable map for that body.</summary>
    public sealed class BodyBiomeResult
    {
        public BodyBiomeResult(string body, BiomeMapFrame? frame)
        {
            Body = body;
            Frame = frame;
        }

        public string Body { get; }

        public BiomeMapFrame? Frame { get; }
    }

    /// <summary>A body's biome map read a row at a time; dispose it when done.</summary>
    public interface IBodyBiomeRead
    {
        BiomeMapDescription Description { get; }

        /// <summary>Fills <paramref name="row"/> with row <paramref name="y"/> of the map, one packed red, green, blue, alpha pixel per column.</summary>
        void ReadRow(int y, uint[] row);
    }

    /// <summary>The game side of <see cref="BodyBiomeServer"/>.</summary>
    public interface IBodyBiomeSource
    {
        /// <summary>True once the game has built its bodies.</summary>
        bool BodiesLoaded { get; }

        /// <summary>
        /// Opens the biome map of <paramref name="body"/>, or null with the reason when it
        /// has none the game can read: no such body, no map, or a map not built.
        /// </summary>
        IBodyBiomeRead? Open(string body, out string reason);
    }

    /// <summary>
    /// Serves each body's biome map once per game, read a few rows each call so a
    /// large map never stalls a frame. A request made before the game has built
    /// its bodies waits until it has. A body with no readable map is answered
    /// with a null frame, which is sent as a frame with no segments: not known,
    /// never an empty or partial map.
    ///
    /// <para><see cref="Tick"/> is meant to be called once per rendered frame, in
    /// every scene.</para>
    /// </summary>
    public sealed class BodyBiomeServer
    {
        /// <summary>The most rows read in one <see cref="Tick"/>: a 4096-wide map is about 20 ms of reading.</summary>
        public const int RowsPerTick = 64;

        private static readonly PerfBudget RequestBudget = new PerfBudget(
            "BodyBiomeServer biome maps requested", threshold: 30, windowSec: 1.0, unit: "requests");

        private readonly IBodyBiomeSource _source;
        private readonly Action<string> _log;
        private readonly ConcurrentQueue<string> _asked = new ConcurrentQueue<string>();

        /* Main thread only, from here down. */
        private readonly HashSet<string> _started = new HashSet<string>(StringComparer.Ordinal);
        private readonly List<string> _waitingForBodies = new List<string>();
        private readonly Queue<Job> _reading = new Queue<Job>();
        private bool _toldWaiting;

        public BodyBiomeServer(IBodyBiomeSource source, Action<string>? log = null)
        {
            _source = source ?? throw new ArgumentNullException(nameof(source));
            _log = log ?? (_ => { });
        }

        /// <summary>Asks for the biome map of the body named <paramref name="body"/>. Any thread; a body already asked for is served once.</summary>
        public void Ask(string body)
        {
            if (!string.IsNullOrEmpty(body))
            {
                _asked.Enqueue(body);
            }
        }

        /// <summary>
        /// MAIN-THREAD: takes new requests, reads up to <see cref="RowsPerTick"/> rows of
        /// the map in hand, and returns the maps now ready. <paramref name="now"/> is a
        /// clock in seconds the performance budget uses.
        /// </summary>
        public List<BodyBiomeResult> Tick(double now)
        {
            var ready = new List<BodyBiomeResult>();
            while (_asked.TryDequeue(out var body))
            {
                RequestBudget.Record(1, now);
                if (_started.Add(body))
                {
                    _waitingForBodies.Add(body);
                }
            }
            StartWaiting(ready);

            var rows = RowsPerTick;
            while (rows > 0 && _reading.Count > 0)
            {
                var job = _reading.Peek();
                try
                {
                    while (rows > 0 && !job.Encoder.Complete)
                    {
                        job.Read.ReadRow(job.Encoder.RowsAdded, job.Row);
                        job.Encoder.AddRow(job.Row);
                        rows--;
                    }
                    if (!job.Encoder.Complete)
                    {
                        break;
                    }
                    _reading.Dequeue();
                    ready.Add(new BodyBiomeResult(job.Body, job.Encoder.Finish(job.Read.Description)));
                }
                catch (Exception ex)
                {
                    _reading.Dequeue();
                    _log("the biome map of " + job.Body + " could not be read: " + ex.Message);
                    ready.Add(new BodyBiomeResult(job.Body, null));
                }
            }
            return ready;
        }

        private void StartWaiting(List<BodyBiomeResult> ready)
        {
            if (_waitingForBodies.Count == 0)
            {
                return;
            }
            if (!_source.BodiesLoaded)
            {
                if (!_toldWaiting)
                {
                    _toldWaiting = true;
                    _log("waiting for the game to build its bodies before serving " + string.Join(", ", _waitingForBodies));
                }
                return;
            }
            foreach (var body in _waitingForBodies)
            {
                IBodyBiomeRead? read;
                string reason;
                try
                {
                    read = _source.Open(body, out reason);
                }
                catch (Exception ex)
                {
                    read = null;
                    reason = ex.Message;
                }
                if (read == null)
                {
                    _log("no biome map for " + body + ": " + reason);
                    ready.Add(new BodyBiomeResult(body, null));
                    continue;
                }
                _reading.Enqueue(new Job(body, read));
            }
            _waitingForBodies.Clear();
            _toldWaiting = false;
        }

        private sealed class Job
        {
            public Job(string body, IBodyBiomeRead read)
            {
                Body = body;
                Read = read;
                Encoder = new BiomeMapEncoder(read.Description.Width, read.Description.Height);
                Row = new uint[read.Description.Width];
            }

            public string Body { get; }

            public IBodyBiomeRead Read { get; }

            public BiomeMapEncoder Encoder { get; }

            public uint[] Row { get; }
        }
    }
}
