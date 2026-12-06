using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// A <c>system.trajectory.fromState</c> reply as a packed frame and as JSON.
    /// Both forms of one reply are held in a fixture the client's decoder test
    /// reads, so each side is checked against the same bytes. Run with
    /// <c>GONOGO_WRITE_FIXTURES=1</c> to write it again.
    /// </summary>
    public class PackedPathReplyTests
    {
        private static BodyState State(double ut, double seed) => new BodyState
        {
            Ut = ut,
            X = 700_000.0 + seed,
            Y = 0.1 + 0.2,
            Z = -0.0,
            Vx = 1e-300,
            Vy = -2246.1234567890123 * seed,
            Vz = 1.0 / 3.0,
        };

        private static PropagatedPath Path(params BodyState[] states) => new PropagatedPath
        {
            Solved = true,
            Kind = TrajectoryKind.Integrated,
            CentreBodyIndex = 1,
            States = new List<BodyState>(states),
            ReachedUt = states[states.Length - 1].Ut,
        };

        private static StatePathsReply Reply()
        {
            var turned = State(10, 3);
            turned.Orientation = new List<double> { 0, 0, 0, 1 };
            var unplaced = State(20, 4);
            unplaced.X = double.NaN;
            return new StatePathsReply
            {
                ProviderId = "stand-in",
                Paths = new List<PropagatedPath>
                {
                    Path(State(1423.1799999989958, 1), State(1423.1999999989957, Math.PI)),
                    PropagatedPath.Refused("No path."),
                    Path(turned),
                    Path(unplaced),
                    Path(State(5e9, 123456.789)),
                },
            };
        }

        private static CommandResponse<object?> Response(StatePathsReply reply) => new CommandResponse<object?>
        {
            RequestId = "r1",
            Result = ChannelEngine.ToWire(reply),
            Meta = new Meta { Source = "game", Vantage = "ksc", ValidAt = 12.5, DeliveredAt = 12.5, Seq = 7 },
        };

        private static byte[] Json() => Encoding.UTF8.GetBytes(EnvelopeCodec.WriteCommandResponse(Response(Reply())));

        private static string FixturePath()
        {
            var at = new DirectoryInfo(AppContext.BaseDirectory);
            while (at != null && !File.Exists(System.IO.Path.Combine(at.FullName, "pnpm-workspace.yaml")))
            {
                at = at.Parent;
            }
            Assert.NotNull(at);
            return System.IO.Path.Combine(at!.FullName, "mod", "golden-fixtures", "packed-reply.json");
        }

        [Fact]
        public void BothFormsAreTheOnesTheClientIsTestedAgainst()
        {
            var fixture = "{\n  \"json\": \"" + Convert.ToBase64String(Json())
                + "\",\n  \"packed\": \"" + Convert.ToBase64String(PackedPathReply.Frame(Response(Reply()))) + "\"\n}\n";
            if (Environment.GetEnvironmentVariable("GONOGO_WRITE_FIXTURES") == "1")
            {
                File.WriteAllText(FixturePath(), fixture);
            }
            Assert.Equal(File.ReadAllText(FixturePath()), fixture);
        }

        [Fact]
        public void OnlyPathsTheirPointsCanCarryArePacked()
        {
            var frame = PackedPathReply.Frame(Response(Reply()));
            Assert.Equal(BinaryLane.Magic, frame[0]);
            Assert.Equal(BinaryLane.LanePackedReply, frame[1]);
            var length = (frame[2] << 24) | (frame[3] << 16) | (frame[4] << 8) | frame[5];
            var json = Encoding.UTF8.GetString(frame, BinaryLane.PackedReplyPrefixBytes, length);

            Assert.Contains("\"states\":{\"packedStates\":2}", json);
            Assert.Contains("\"states\":{\"packedStates\":1}", json);
            Assert.Contains("\"orientation\":[0,0,0,1]", json);
            Assert.Contains("\"x\":\"NaN\"", json);
            Assert.Equal(
                BinaryLane.PackedReplyPrefixBytes + length + (3 * BinaryLane.PackedStateDoubles * sizeof(double)),
                frame.Length);
        }

        [Fact]
        public void APackedValueIsTheOneTheJsonReadsAs()
        {
            var reply = Reply();
            var frame = PackedPathReply.Frame(Response(reply));
            var length = (frame[2] << 24) | (frame[3] << 16) | (frame[4] << 8) | frame[5];
            var at = BinaryLane.PackedReplyPrefixBytes + length;
            var parsed = EnvelopeCodec.ParseCommandResponse(Encoding.UTF8.GetString(Json()));
            var paths = (List<object?>)((Dictionary<string, object?>)parsed.Result!)["paths"]!;
            foreach (var index in new[] { 0, 4 })
            {
                foreach (var entry in (List<object?>)((Dictionary<string, object?>)paths[index]!)["states"]!)
                {
                    var state = (Dictionary<string, object?>)entry!;
                    foreach (var key in new[] { "ut", "x", "y", "z", "vx", "vy", "vz" })
                    {
                        Assert.Equal(
                            BitConverter.DoubleToInt64Bits(Convert.ToDouble(state[key])),
                            BitConverter.ToInt64(frame, at));
                        at += sizeof(double);
                    }
                }
            }
            Assert.Equal(frame.Length, at);
        }

        [Fact]
        public void AReplyWithNoPointsIsJson()
        {
            var empty = new StatePathsReply { Paths = new List<PropagatedPath> { PropagatedPath.Refused("No path.") } };
            Assert.Equal((byte)'{', PackedPathReply.Frame(Response(empty))[0]);
        }
    }
}
