using System;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading;
using Sitrep.Host;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// Moves an engine's real-seconds clock on without waiting. A periodic
    /// repeat is held back until a real second has passed, so a test that reads
    /// what was sent without sitting out a silence would otherwise see no
    /// repeat at all, and one asserting that no repeat comes would pass whatever
    /// the engine did.
    /// </summary>
    internal static class SilenceClock
    {
        private static readonly FieldInfo RealSeconds =
            typeof(ChannelEngine).GetField("_nowRealSec", BindingFlags.Instance | BindingFlags.NonPublic)
            ?? throw new MissingFieldException(nameof(ChannelEngine), "_nowRealSec");

        private static readonly ConditionalWeakTable<ChannelEngine, Skipped> Skips = new ConditionalWeakTable<ChannelEngine, Skipped>();

        /// <summary>Counts <paramref name="silence"/> as passed on <paramref name="engine"/>'s real clock. An engine whose test steps that clock itself is left alone.</summary>
        public static void Skip(ChannelEngine engine, TimeSpan silence)
        {
            Skipped? skipped;
            lock (Skips)
            {
                if (!Skips.TryGetValue(engine, out skipped))
                {
                    var own = (Func<double>)RealSeconds.GetValue(engine)!;
                    if (own.Method.DeclaringType?.DeclaringType != typeof(ChannelEngine))
                    {
                        return;
                    }
                    skipped = new Skipped();
                    Skips.Add(engine, skipped);
                    var clock = skipped;
                    engine.SetRealClockForTests(() => own() + Volatile.Read(ref clock.Seconds));
                }
                Volatile.Write(ref skipped.Seconds, skipped.Seconds + silence.TotalSeconds);
            }
        }

        private sealed class Skipped
        {
            public double Seconds;
        }
    }
}
