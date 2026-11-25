using System;
using Gonogo.KSP;
using Xunit;
using ContractVector = Sitrep.Contract.Vector3d;

namespace Gonogo.KSP.Tests
{
    public class SceneFrameTests
    {
        private static (ContractVector X, ContractVector Z) Turned(double angle) => (
            new ContractVector(Math.Cos(angle), Math.Sin(angle), 0.0),
            new ContractVector(-Math.Sin(angle), Math.Cos(angle), 0.0));

        [Theory]
        [InlineData(0.0)]
        [InlineData(0.7)]
        [InlineData(-2.4)]
        [InlineData(3.1)]
        public void ReadsTheTurnBackOffTheTwoAxes(double angle)
        {
            var (x, z) = Turned(angle);

            Assert.Equal(angle, SceneFrame.TurnAboutPole(x, z)!.Value, 9);
        }

        /*
         * The game's own frame, ported from Planetarium.CelestialFrame in the shipped assembly:
         * SetFrame, PlanetaryFrame (degrees in) and the two conversions. Zup is PlanetaryFrame(0, 90, inverseRotAngle).
         */
        private sealed class GameFrame
        {
            public double[] X = new double[3];
            public double[] Y = new double[3];
            public double[] Z = new double[3];

            public static GameFrame Zup(double inverseRotAngleDegrees)
            {
                var a = (0.0 - 90.0) * Math.PI / 180.0;
                var b = (90.0 - 90.0) * Math.PI / 180.0;
                var c = (inverseRotAngleDegrees + 90.0) * Math.PI / 180.0;
                double ca = Math.Cos(a), sa = Math.Sin(a);
                double cb = Math.Cos(b), sb = Math.Sin(b);
                double cc = Math.Cos(c), sc = Math.Sin(c);
                return new GameFrame
                {
                    X = new[] { ca * cc - sa * cb * sc, sa * cc + ca * cb * sc, sb * sc },
                    Y = new[] { -ca * sc - sa * cb * cc, -sa * sc + ca * cb * cc, sb * cc },
                    Z = new[] { sa * sb, -ca * sb, cb },
                };
            }

            public ContractVector WorldToLocal(double x, double y, double z) => new ContractVector(
                x * X[0] + y * X[1] + z * X[2],
                x * Y[0] + y * Y[1] + z * Y[2],
                x * Z[0] + y * Z[1] + z * Z[2]);

            public ContractVector LocalToWorld(double x, double y, double z) => new ContractVector(
                x * X[0] + y * Y[0] + z * Z[0],
                x * X[1] + y * Y[1] + z * Z[1],
                x * X[2] + y * Y[2] + z * Z[2]);
        }

        [Theory]
        [InlineData(0.0)]
        [InlineData(37.0)]
        [InlineData(200.0)]
        [InlineData(-90.0)]
        public void ReadsTheTurnOffTheGamesOwnFrameAsTheInverseRotationAngle(double degrees)
        {
            var zup = GameFrame.Zup(degrees);
            // Exactly as KspHost reads it: the scene's x axis and its z axis written (x, z, y) as (0, 1, 0).
            var turn = SceneFrame.TurnAboutPole(zup.LocalToWorld(1, 0, 0), zup.LocalToWorld(0, 1, 0));

            Assert.NotNull(turn);
            var expected = Math.Atan2(Math.Sin(degrees * Math.PI / 180.0), Math.Cos(degrees * Math.PI / 180.0));
            Assert.Equal(expected, turn!.Value, 9);
        }

        [Theory]
        [InlineData(0.0)]
        [InlineData(37.0)]
        public void CarriesASceneVectorWrittenXzyIntoTheNonRotatingAxesByThatTurn(double degrees)
        {
            var zup = GameFrame.Zup(degrees);
            var turn = SceneFrame.TurnAboutPole(zup.LocalToWorld(1, 0, 0), zup.LocalToWorld(0, 1, 0))!.Value;
            // A scene vector (sx, sy, sz), the game's own way: LocalToWorld of (sx, sz, sy).
            var game = zup.LocalToWorld(3.0, 5.0, 7.0);
            // The same vector turned about the pole by the turn, the pair (3, 5) in the plane.
            var byTurn = new ContractVector(
                3.0 * Math.Cos(turn) - 5.0 * Math.Sin(turn),
                3.0 * Math.Sin(turn) + 5.0 * Math.Cos(turn),
                7.0);

            Assert.Equal(game.X, byTurn.X, 9);
            Assert.Equal(game.Y, byTurn.Y, 9);
            Assert.Equal(game.Z, byTurn.Z, 9);
        }

        [Fact]
        public void TheOldPairingOfTheFramesInverseReadAtTheEquatorAndThePoleIsNoTurnAtAll()
        {
            // WorldToLocal of the world's z axis is the pole whatever the turn, which is why the turn once read as absent.
            var zup = GameFrame.Zup(37.0);

            Assert.Null(SceneFrame.TurnAboutPole(zup.WorldToLocal(1, 0, 0), zup.WorldToLocal(0, 0, 1)));
        }

        [Fact]
        public void IsAbsentWhenTheFrameIsTiltedOffTheEquator()
        {
            var tilted = new ContractVector(0.8, 0.0, 0.6);
            var (_, z) = Turned(0.3);

            Assert.Null(SceneFrame.TurnAboutPole(tilted, z));
        }

        [Fact]
        public void IsAbsentWhenTheTwoAxesAreAReflectionOfATurn()
        {
            var (x, z) = Turned(0.5);
            var reflected = new ContractVector(-z.X, -z.Y, z.Z);

            Assert.Null(SceneFrame.TurnAboutPole(x, reflected));
        }

        [Fact]
        public void IsAbsentWhenTheGameGivesNoNumber()
        {
            var nan = new ContractVector(double.NaN, 0.0, 0.0);
            var (_, z) = Turned(0.0);

            Assert.Null(SceneFrame.TurnAboutPole(nan, z));
        }
    }
}
