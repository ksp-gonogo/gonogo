using System;
using System.Collections.Generic;
using System.Threading;
using Sitrep.Contract;
using Sitrep.Host;
using Sitrep.Host.CommandCentres;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// Covers the F1 capture-on-main / handle-on-Courier seam
    /// (<see cref="IUplinkHost.AddSampledSource"/>): the capture runs on the
    /// tick (main-loop) thread, its exact opaque result is carried to and
    /// handed to the handle on the Courier thread, and a throwing capture
    /// degrades only its own owning uplink: every other source and the rest
    /// of the tick keep running.
    /// </summary>
    public class SampledSourceTests
    {
        private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(5);

        [Fact]
        public void CaptureRunsOnTickThreadHandleRunsOnCourierAndReceivesExactCapture()
        {
            var capturePayload = new object();
            int captureThreadId = 0;
            int handleThreadId = 0;
            int samplerThreadId = 0;
            object? handleReceived = null;

            var uplink = new RecordingUplink(
                "sampled.thread",
                capture: _ =>
                {
                    captureThreadId = Thread.CurrentThread.ManagedThreadId;
                    return capturePayload;
                },
                handle: value =>
                {
                    handleThreadId = Thread.CurrentThread.ManagedThreadId;
                    handleReceived = value;
                },
                onSample: () => samplerThreadId = Thread.CurrentThread.ManagedThreadId);

            using var engine = new ChannelEngine("ws://127.0.0.1:0");
            engine.RegisterUplink(uplink);
            engine.Start();

            var testThreadId = Thread.CurrentThread.ManagedThreadId;
            engine.TickAndWait(1.0, new KspSnapshot { Ut = 1.0 }, Timeout);

            // Handle got the EXACT object the capture returned (reference identity).
            Assert.Same(capturePayload, handleReceived);

            // Capture ran on the caller's (main-loop) thread, synchronously
            // inside TickAndWait, before the job crossed to the Courier.
            Assert.Equal(testThreadId, captureThreadId);

            // Handle ran on a DIFFERENT thread (the Courier), the same one an
            // ordinary ISnapshotSampler runs on.
            Assert.NotEqual(captureThreadId, handleThreadId);
            Assert.Equal(samplerThreadId, handleThreadId);
        }

        [Fact]
        public void AThrowingCaptureIsRetriedNextTickAndDoesNotDegradeItsUplinkOrTheTick()
        {
            int throwingCaptureCalls = 0;
            int throwingHandleCalls = 0;
            int healthyHandleCalls = 0;
            object? healthyReceived = null;
            var healthyPayload = new object();

            var throwing = new RecordingUplink(
                "sampled.throwing",
                capture: _ =>
                {
                    throwingCaptureCalls++;
                    throw new InvalidOperationException("boom");
                },
                handle: _ => throwingHandleCalls++);

            var healthy = new RecordingUplink(
                "sampled.healthy",
                capture: _ => healthyPayload,
                handle: value =>
                {
                    healthyHandleCalls++;
                    healthyReceived = value;
                });

            using var engine = new ChannelEngine("ws://127.0.0.1:0");
            engine.RegisterUplink(throwing);
            engine.RegisterUplink(healthy);
            engine.Start();

            engine.TickAndWait(1.0, new KspSnapshot { Ut = 1.0 }, Timeout);

            // The throwing capture's handle never ran (no value produced); the
            // healthy one did, with its exact captured payload, the tick
            // completed for it.
            Assert.Equal(0, throwingHandleCalls);
            Assert.Equal(1, healthyHandleCalls);
            Assert.Same(healthyPayload, healthyReceived);

            // A CAPTURE throw is TRANSIENT (e.g. a KSP read before the game is
            // ready): it must NOT mark the uplink Unavailable, it retries. (The
            // SCANsat "coverage never surfaces" root cause was exactly a transient
            // early-tick capture throw permanently disabling the sampler.)
            Assert.True(engine.AvailabilityOf("sampled.throwing").IsAvailable);
            Assert.True(engine.AvailabilityOf("sampled.healthy").IsAvailable);

            var throwingCallsAfterFirstTick = throwingCaptureCalls;

            // Second tick: the throwing source is RETRIED (not permanently
            // disabled), so its capture runs again; the healthy one keeps going.
            engine.TickAndWait(2.0, new KspSnapshot { Ut = 2.0 }, Timeout);

            Assert.True(
                throwingCaptureCalls > throwingCallsAfterFirstTick,
                "a transient capture throw must be retried on the next tick, not permanently disabled");
            Assert.Equal(2, healthyHandleCalls);
        }

        [Fact]
        public void AThrowingHandleIsLoggedWithTheFrameThatThrew()
        {
            var lines = new System.Collections.Concurrent.ConcurrentQueue<string>();
            var throwing = new RecordingUplink("sampled.throwing", capture: _ => new object(), handle: _ => ThrowFromHere());

            using var engine = new ChannelEngine("ws://127.0.0.1:0");
            engine.SetDiagnosticLog(lines.Enqueue);
            engine.RegisterUplink(throwing);
            engine.Start();

            engine.TickAndWait(1.0, new KspSnapshot { Ut = 1.0 }, Timeout);

            Assert.False(engine.AvailabilityOf("sampled.throwing").IsAvailable);
            Assert.Contains(lines, line => line.Contains("threw (DISABLED)") && line.Contains(nameof(ThrowFromHere)));
        }

        private static void ThrowFromHere() => throw new InvalidOperationException("boom");

        [Fact]
        public void AThrowingHandleMarksItsRosterRowStoppedWhileRunning()
        {
            var throwing = new RecordingUplink("sampled.stopped", capture: _ => new object(), handle: _ => ThrowFromHere());
            var refused = new RecordingUplink("sampled.refused", capture: _ => new object(), handle: _ => { }, throwInRegister: true);
            var running = new RecordingUplink("sampled.running", capture: _ => new object(), handle: _ => { });

            using var engine = new ChannelEngine("ws://127.0.0.1:0");
            engine.RegisterUplink(throwing);
            engine.RegisterUplink(refused);
            engine.RegisterUplink(running);
            engine.Start();

            Assert.Equal(false, RosterField(engine, "sampled.stopped", "stoppedWhileRunning"));

            engine.TickAndWait(1.0, new KspSnapshot { Ut = 1.0 }, Timeout);

            Assert.Equal(false, RosterField(engine, "sampled.stopped", "available"));
            Assert.Equal(true, RosterField(engine, "sampled.stopped", "stoppedWhileRunning"));
            Assert.Contains("boom", (string)RosterField(engine, "sampled.stopped", "reason")!);
            Assert.Equal(false, RosterField(engine, "sampled.refused", "stoppedWhileRunning"));
            Assert.Equal(false, RosterField(engine, "sampled.running", "stoppedWhileRunning"));
        }

        private static object? RosterField(ChannelEngine engine, string id, string field)
        {
            var roster = (List<object?>)((Dictionary<string, object?>)engine.PayloadOf(ChannelEngine.UplinksTopic)!)["uplinks"]!;
            foreach (var entry in roster)
            {
                var fields = (Dictionary<string, object?>)entry!;
                if ((string)fields["id"]! == id) return fields.TryGetValue(field, out var value) ? value : "absent";
            }
            throw new InvalidOperationException("no roster row for " + id);
        }

        [Fact]
        public void ARegistrationThatAddsASampledSourceThenThrowsDisablesThatCaptureForever()
        {
            int captureCalls = 0;

            // Register adds a sampled source, THEN throws. Fix #4: the catch
            // must route through MarkUplinkUnavailable so the already-registered
            // source's Disabled flag is set; otherwise RunCaptures (which gates
            // only on source.Disabled, not _availability) keeps invoking the
            // half-initialised capture every tick forever.
            var failing = new RecordingUplink(
                "sampled.regfail",
                capture: _ =>
                {
                    captureCalls++;
                    return new object();
                },
                handle: _ => { },
                throwInRegister: true);

            using var engine = new ChannelEngine("ws://127.0.0.1:0");
            engine.RegisterUplink(failing);
            engine.Start();

            Assert.False(engine.AvailabilityOf("sampled.regfail").IsAvailable);

            engine.TickAndWait(1.0, new KspSnapshot { Ut = 1.0 }, Timeout);
            engine.TickAndWait(2.0, new KspSnapshot { Ut = 2.0 }, Timeout);

            // The capture never ran on either tick, the source was disabled
            // by the registration-failure path, not left live.
            Assert.Equal(0, captureCalls);
        }

        /// <summary>
        /// The command-delay matrix a command centre writes is engine state
        /// that command dispatch and currency spends read back, not a published
        /// channel, so it has to be current whether or not a client is
        /// subscribed to anything. Registered ungated (the two-argument
        /// overload), it is.
        /// </summary>
        [Fact]
        public void AnUngatedSampledSourceWritesTheDelayLedgerWithNothingSubscribed()
        {
            var uplink = new LedgerWritingUplink(gatedOnFleetTopics: false);

            using var engine = new ChannelEngine("ws://127.0.0.1:0");
            engine.RegisterUplink(uplink);
            engine.Start();

            // No client has ever connected, let alone subscribed.
            engine.TickAndWait(1.0, new KspSnapshot { Ut = 1.0 }, Timeout);

            Assert.Equal(
                LedgerWritingUplink.VesselSeconds,
                engine.LedgerDelayFor(LedgerWritingUplink.Centre, ChannelEngine.FleetNodePrefix + LedgerWritingUplink.Vessel));
            Assert.Equal(
                LedgerWritingUplink.CentreSeconds,
                engine.LedgerDelayFor(LedgerWritingUplink.Centre, ChannelEngine.CentreNodePrefix + LedgerWritingUplink.OtherCentre));
        }

        /// <summary>
        /// The contrast that makes the test above load-bearing: the same writes
        /// registered behind a topic-prefix gate never happen at all while
        /// nothing is subscribed, so a ledger on that overload would hand
        /// command dispatch whatever stale (or absent) number it had before the
        /// last dashboard closed.
        /// </summary>
        [Fact]
        public void ATopicPrefixGatedSampledSourceWritesNothingWithNothingSubscribed()
        {
            var uplink = new LedgerWritingUplink(gatedOnFleetTopics: true);

            using var engine = new ChannelEngine("ws://127.0.0.1:0");
            engine.RegisterUplink(uplink);
            engine.Start();

            engine.TickAndWait(1.0, new KspSnapshot { Ut = 1.0 }, Timeout);

            Assert.True(double.IsPositiveInfinity(
                engine.LedgerDelayFor(LedgerWritingUplink.Centre, ChannelEngine.FleetNodePrefix + LedgerWritingUplink.Vessel)));
            Assert.True(double.IsPositiveInfinity(
                engine.LedgerDelayFor(LedgerWritingUplink.Centre, ChannelEngine.CentreNodePrefix + LedgerWritingUplink.OtherCentre)));
        }

        /// <summary>
        /// Mirrors <c>Gonogo.KSP.CommandCentres.CommandCentreDelayUplink</c>'s
        /// ledger half: a sampled source whose only job is writing
        /// (vantage, node) command-delay rows. The <paramref name="gatedOnFleetTopics"/>
        /// switch is the difference the two tests above turn on.
        /// </summary>
        private sealed class LedgerWritingUplink : ISitrepUplink
        {
            public const string Centre = "dsn-canberra";
            public const string OtherCentre = "ksc";
            public const string Vessel = "vessel-guid";
            public const double VesselSeconds = 7.5;
            public const double CentreSeconds = 2.5;

            private readonly bool _gatedOnFleetTopics;
            private IUplinkHost? _host;

            public LedgerWritingUplink(bool gatedOnFleetTopics) => _gatedOnFleetTopics = gatedOnFleetTopics;

            public UplinkManifest Manifest { get; } = new UplinkManifest { Id = "ledger-writing", Version = "1.0.0" };

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public void Register(IUplinkHost host)
            {
                _host = host;
                if (_gatedOnFleetTopics)
                {
                    host.AddSampledSource(Capture, Apply, ChannelEngine.FleetNodePrefix);
                    return;
                }
                host.AddSampledSource(Capture, Apply);
            }

            private object? Capture(KspSnapshot? snapshot) => snapshot;

            private void Apply(object? captured)
            {
                (_host as ICommandReachWriter)?.SetAuthorityDelays(new[] { (Centre, Vessel, VesselSeconds) });
                _host?.SetCentreDelay(Centre, OtherCentre, CentreSeconds);
            }
        }

        private sealed class RecordingUplink : ISitrepUplink, ISnapshotSampler
        {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

            private readonly Func<KspSnapshot?, object?> _capture;
            private readonly Action<object?> _handle;
            private readonly Action? _onSample;
            private readonly bool _throwInRegister;

            public RecordingUplink(
                string id,
                Func<KspSnapshot?, object?> capture,
                Action<object?> handle,
                Action? onSample = null,
                bool throwInRegister = false)
            {
                _capture = capture;
                _handle = handle;
                _onSample = onSample;
                _throwInRegister = throwInRegister;
                Manifest = new UplinkManifest { Id = id, Version = "1.0.0" };
            }

            public UplinkManifest Manifest { get; }

            public void Register(IUplinkHost host)
            {
                host.AddSampledSource(_capture, _handle);
                if (_onSample != null)
                {
                    host.AddSampler(this);
                }
                if (_throwInRegister)
                {
                    throw new InvalidOperationException("register boom (after AddSampledSource)");
                }
            }

            public void Sample(KspSnapshot snapshot) => _onSample?.Invoke();
        }
    }
}
