using System;
using System.Collections.Generic;
using System.Threading;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A command with a requirement the game enforces and an advisory one it
    /// does not: the advisory one is published as advice and never stops a
    /// dispatch, while the enforced one still refuses.
    /// </summary>
    public class AdvisoryRequirementTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;

        [Fact]
        public void AnUnmetAdvisoryRequirementIsCheckedAsAdviceCarryingItsReason()
        {
            using var engine = Started(out _);
            try
            {
                var verdict = Check(engine, Call(pad: "clear", crew: AdvisedUplink.Untrained));

                Assert.Equal(GateOutcome.Advise, verdict.Outcome);
                Assert.Equal(CommandErrorCode.NotClearToProceed, verdict.ErrorCode);
                Assert.Equal(AdvisedUplink.UntrainedDetail, verdict.Detail);
            }
            finally { engine.Stop(); }
        }

        [Fact]
        public void AnUnmetAdvisoryRequirementDoesNotStopTheDispatch()
        {
            using var engine = Started(out var uplink);
            try
            {
                var result = Dispatch(engine, AdvisedUplink.Command, Call(pad: "clear", crew: AdvisedUplink.Untrained));

                Assert.True(result.Success, result.Detail);
                Assert.Equal(1, uplink.Runs);
            }
            finally { engine.Stop(); }
        }

        [Fact]
        public void AnEnforcedRequirementThatFailsOutranksTheAdvice()
        {
            using var engine = Started(out var uplink);
            try
            {
                var verdict = Check(engine, Call(pad: AdvisedUplink.Busy, crew: AdvisedUplink.Untrained));
                Assert.Equal(GateOutcome.Fail, verdict.Outcome);
                Assert.Equal(AdvisedUplink.BusyDetail, verdict.Detail);

                var result = Dispatch(engine, AdvisedUplink.Command, Call(pad: AdvisedUplink.Busy, crew: AdvisedUplink.Untrained));
                Assert.False(result.Success);
                Assert.Equal(0, uplink.Runs);
            }
            finally { engine.Stop(); }
        }

        [Fact]
        public void AnAdvisoryRequirementThatCannotReadNeitherAdvisesNorStops()
        {
            using var engine = Started(out var uplink);
            try
            {
                var verdict = Check(engine, Call(pad: "clear", crew: AdvisedUplink.Unreadable));
                Assert.Equal(GateOutcome.Pass, verdict.Outcome);

                var result = Dispatch(engine, AdvisedUplink.Command, Call(pad: "clear", crew: AdvisedUplink.Unreadable));
                Assert.True(result.Success, result.Detail);
                Assert.Equal(1, uplink.Runs);
            }
            finally { engine.Stop(); }
        }

        [Fact]
        public void AMetAdvisoryRequirementPasses()
        {
            using var engine = Started(out _);
            try
            {
                var verdict = Check(engine, Call(pad: "clear", crew: "Valentina"));

                Assert.Equal(GateOutcome.Pass, verdict.Outcome);
            }
            finally { engine.Stop(); }
        }

        private static Dictionary<string, object> Call(string pad, string crew) =>
            new Dictionary<string, object> { ["pad"] = pad, ["crew"] = crew };

        private static ChannelEngine Started(out AdvisedUplink uplink)
        {
            var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            uplink = new AdvisedUplink();
            engine.RegisterUplink(uplink);
            engine.Start();
            return engine;
        }

        private static CommandResult Dispatch(ChannelEngine engine, string command, object args)
        {
            object? result = null;
            engine.DispatchCommandAndWait(command, args, "home", r => result = r, Timeout);
            return Assert.IsAssignableFrom<CommandResult>(result);
        }

        private static GateVerdict Check(ChannelEngine engine, Dictionary<string, object> args)
        {
            var result = Dispatch(
                engine,
                ChannelEngine.GateCheckCommand,
                new Dictionary<string, object> { ["command"] = AdvisedUplink.Command, ["args"] = args });
            Assert.True(result.Success, result.Detail);
            return Assert.IsType<CommandResult<GateVerdict>>(result).Payload!;
        }

        private sealed class AdvisedUplink : ISitrepUplink
        {
            public const string Command = "test.advised.launch";
            public const string Busy = "busy";
            public const string BusyDetail = "the pad is occupied";
            public const string Untrained = "Jebediah";
            public const string UntrainedDetail = "Jebediah is not trained for this pod";
            public const string Unreadable = "Bill";

            private int _runs;

            public int Runs => Volatile.Read(ref _runs);

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest => new UplinkManifest
            {
                Id = "advisory-gate-test",
                Version = "1.0.0",
                Commands = new List<CommandDeclaration>
                {
                    new CommandDeclaration
                    {
                        Command = Command,
                        Delay = DelayRole.TrueNow,
                        Requires = new[]
                        {
                            new CommandRequirement { Kind = CrewGate.GateKind, Needs = new[] { "crew" }, Advisory = true },
                            new CommandRequirement { Kind = PadGate.GateKind, Needs = new[] { "pad" } },
                        },
                    },
                },
            };

            public void Register(IUplinkHost host)
            {
                host.AddGateEvaluator(new PadGate());
                host.AddGateEvaluator(new CrewGate());
                host.AddCommandHandler<object?, CommandResult>(Command, _ =>
                {
                    Interlocked.Increment(ref _runs);
                    return CommandResult.Ok();
                });
            }

            private sealed class PadGate : ICommandGateEvaluator
            {
                public const string GateKind = "test-advised-pad";

                public string Kind => GateKind;

                public GateVerdict Evaluate(CommandRequirement requirement, IGateArguments arguments) =>
                    arguments.TryGet("pad", out var pad) && (pad as string) == Busy
                        ? GateVerdict.Fail(CommandErrorCode.WrongState, BusyDetail)
                        : GateVerdict.Pass();
            }

            private sealed class CrewGate : ICommandGateEvaluator
            {
                public const string GateKind = "test-advised-crew";

                public string Kind => GateKind;

                public GateVerdict Evaluate(CommandRequirement requirement, IGateArguments arguments)
                {
                    arguments.TryGet("crew", out var crew);
                    switch (crew as string)
                    {
                        case Untrained: return GateVerdict.Fail(CommandErrorCode.NotClearToProceed, UntrainedDetail);
                        case Unreadable: throw new InvalidOperationException("the roster is not loaded");
                        default: return GateVerdict.Pass();
                    }
                }
            }
        }
    }
}
