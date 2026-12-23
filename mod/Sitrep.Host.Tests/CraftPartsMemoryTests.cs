using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Threading;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;
using Xunit.Abstractions;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// What keeping every craft's parts in its lane costs, by the collector's own
    /// count, with a 20 minute delay and the lanes as full as they get.
    /// </summary>
    [Collection(HeapMeasurementCollection.Name)]
    public class CraftPartsMemoryTests
    {
        private const double Delay = 1200.0;
        private const double End = 6000.0;
        private const double Megabyte = 1024.0 * 1024.0;
        private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(30);
        private readonly ITestOutputHelper _output;

        public CraftPartsMemoryTests(ITestOutputHelper output) => _output = output;

        [Fact]
        public void ACraftOnRailsAddsUnderHalfAMegabyte()
        {
            var perCraft = AddedPerCraft(craft: 20, parts: 72, everyUt: CraftLanePolicy.Current.OnRailsIntervalUt, warming: false);

            _output.WriteLine($"on rails, 72 parts: {perCraft:N2} MB a craft");
            Assert.InRange(perCraft, 0.0, 0.5);
        }

        [Fact]
        public void ALoadedCraftAddsUnderFifteenMegabytes()
        {
            var perCraft = AddedPerCraft(craft: 4, parts: 72, everyUt: CraftLanePolicy.Current.LoadedPartsIntervalUt, warming: true);

            _output.WriteLine($"in physics range, 72 parts: {perCraft:N2} MB a craft");
            Assert.InRange(perCraft, 0.0, 15.0);
        }

        /// <summary>The flown craft is read every second and warms on each, so its own lane is the fullest one.</summary>
        [Fact]
        public void TheFlownCraftsOwnLaneAddsUnderFifteenMegabytes()
        {
            _ = HeldAfterFlying(follows: true, seconds: 60);
            var without = HeldAfterFlying(follows: false, seconds: 3600);
            var with = HeldAfterFlying(follows: true, seconds: 3600);
            var added = (with - without) / Megabyte;

            _output.WriteLine($"flown, 72 parts: {without / Megabyte:N1} MB with no lane, {added:N2} MB added by it");
            Assert.InRange(added, -1.0, 15.0);
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static long HeldAfterFlying(bool follows, int seconds)
        {
            var before = SettledLiveBytes();
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new PartsUplink(follows));
            engine.Start();
            try
            {
                var id = new Guid(1, 0, 0, new byte[8]).ToString();
                for (var ut = 0; ut <= seconds; ut++)
                {
                    engine.TickAndWait(ut, Reading(ut, id, 72, 290 + 2.0 * ut), Timeout);
                }
                return HeldSampleSizeTests.LiveBytes() - before;
            }
            finally
            {
                engine.Stop();
                Stopped.Add(new WeakReference(engine));
            }
        }

        private static double AddedPerCraft(int craft, int parts, double everyUt, bool warming)
        {
            _ = HeldAtTheEnd(1, 1, 30, warming);
            var without = HeldAtTheEnd(craft, 0, everyUt, warming);
            var with = HeldAtTheEnd(craft, parts, everyUt, warming);
            return (with - without) / Megabyte / craft;
        }

        /// <summary>Live heap an engine holds after <see cref="End"/> seconds of every craft reporting; with no parts, each craft reports none.</summary>
        [MethodImpl(MethodImplOptions.NoInlining)]
        private static long HeldAtTheEnd(int craft, int parts, double everyUt, bool warming)
        {
            var before = SettledLiveBytes();
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new PartsUplink());
            engine.Start();
            try
            {
                var ids = Enumerable.Range(0, craft).Select(i => new Guid(i + 1, 0, 0, new byte[8]).ToString()).ToArray();
                for (var ut = 0.0; ut <= End; ut += everyUt)
                {
                    foreach (var id in ids)
                    {
                        engine.SetVesselDelay(id, Delay);
                        engine.WriteCraftSnapshot(id, Reading(ut, id, parts, warming ? 290 + ut : (double?)null));
                        if (warming)
                        {
                            // A craft in physics range is read again before its parts are due.
                            engine.WriteCraftSnapshot(id, Reading(ut + CraftLanePolicy.Current.LoadedIntervalUt, id, 0, null));
                        }
                    }
                    engine.TickAndWait(ut, new KspSnapshot { Ut = ut, Values = new Dictionary<string, object?>() }, Timeout);
                }
                return HeldSampleSizeTests.LiveBytes() - before;
            }
            finally
            {
                engine.Stop();
                Stopped.Add(new WeakReference(engine));
            }
        }

        /// <summary>Live heap once every engine an earlier run stopped has been collected, since one still held would be counted as this run's.</summary>
        private static long SettledLiveBytes()
        {
            var waited = Stopwatch.StartNew();
            while (Stopped.Any(engine => engine.IsAlive))
            {
                Assert.True(waited.Elapsed < Timeout, "a stopped engine was still held " + Timeout.TotalSeconds + " s later");
                Thread.Sleep(50);
                HeldSampleSizeTests.LiveBytes();
            }
            Stopped.Clear();
            return HeldSampleSizeTests.LiveBytes();
        }

        private static readonly List<WeakReference> Stopped = new List<WeakReference>();

        private static KspSnapshot Reading(double ut, string id, int parts, double? temp)
        {
            var vessel = new Dictionary<string, object?> { ["identity"] = new Dictionary<string, object?> { ["id"] = id } };
            if (parts > 0)
            {
                var wire = (Dictionary<string, object?>)HeldSampleSizeTests.PartsWire(parts, 1);
                foreach (Dictionary<string, object?> row in ((List<object?>)wire["parts"]!).Cast<Dictionary<string, object?>>())
                {
                    row["currentTemp"] = temp;
                    row["skinTemp"] = temp;
                }
                vessel["topology"] = wire["parts"];
            }
            return new KspSnapshot { Ut = ut, Values = new Dictionary<string, object?> { ["vessel"] = vessel } };
        }

        private sealed class PartsUplink : ISitrepUplink
        {
            private readonly bool _follows;

            public PartsUplink(bool follows = true) => _follows = follows;

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "craft-parts-memory-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Discrete,
                        Topic = VesselPartsViewProvider.PartsTopic,
                        Delivery = Delivery.LossyLatest,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                        Delay = DelayRole.Delayed,
                    },
                },
            };

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(VesselPartsViewProvider.PartsTopic, new VesselPartsHold().BuildWire);
                if (_follows)
                {
                    ((ICraftLaneHost)host).FollowActiveCraft(VesselPartsViewProvider.PartsTopic);
                }
                host.SetSignalDelaySource(_ => new CommsDelay { OneWaySeconds = Delay, Source = CommsDelaySource.SignalDelay });
            }
        }
    }
}
