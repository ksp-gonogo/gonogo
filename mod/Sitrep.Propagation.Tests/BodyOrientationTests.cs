using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Xunit;

namespace Sitrep.Propagation.Tests
{
    /// <summary>The stock provider turns a body about its pole by the angle the game turns it.</summary>
    public class BodyOrientationTests
    {
        private const int Kerbin = 1;
        private const double Period = 21_549.425183089825;
        private const double Initial = 90.0;

        private static IBodyOrientationProvider Provider(double? period = Period, double? initial = Initial) =>
            new KeplerProvider(new List<SystemBody>
            {
                new SystemBody(-1, null),
                new SystemBody(0, null, period, initial),
            });

        /* Turns v by q as q v q*. */
        private static Vector3d Turn(Rotation q, Vector3d v)
        {
            var u = new Vector3d(q.X, q.Y, q.Z);
            var t = Cross(u, v) * 2.0;
            return v + (t * q.W) + Cross(u, t);
        }

        private static Vector3d Cross(Vector3d a, Vector3d b) =>
            new Vector3d((a.Y * b.Z) - (a.Z * b.Y), (a.Z * b.X) - (a.X * b.Z), (a.X * b.Y) - (a.Y * b.X));

        [Fact]
        public void ThePrimeMeridianFacesTheInitialRotationAtUtZero()
        {
            var q = Provider().BodyOrientation(Kerbin, 0.0);

            Assert.NotNull(q);
            var meridian = Turn(q!.Value, new Vector3d(1.0, 0.0, 0.0));
            Assert.Equal(0.0, meridian.X, 9);
            Assert.Equal(1.0, meridian.Y, 9);
            Assert.Equal(0.0, meridian.Z, 9);
        }

        [Fact]
        public void AQuarterPeriodLaterItHasTurnedNinetyDegreesEastAboutThePole()
        {
            var q = Provider().BodyOrientation(Kerbin, Period / 4.0);

            var meridian = Turn(q!.Value, new Vector3d(1.0, 0.0, 0.0));
            Assert.Equal(-1.0, meridian.X, 9);
            Assert.Equal(0.0, meridian.Y, 9);
            var pole = Turn(q.Value, new Vector3d(0.0, 0.0, 1.0));
            Assert.Equal(1.0, pole.Z, 12);
        }

        [Fact]
        public void ARetrogradeBodyTurnsTheOtherWay()
        {
            var q = Provider(-Period).BodyOrientation(Kerbin, Period / 4.0);

            var meridian = Turn(q!.Value, new Vector3d(1.0, 0.0, 0.0));
            Assert.Equal(1.0, meridian.X, 9);
            Assert.Equal(0.0, meridian.Y, 9);
        }

        [Fact]
        public void ABodyThatDoesNotTurnOrIsNotListedHasNoOrientation()
        {
            Assert.Null(Provider(period: null).BodyOrientation(Kerbin, 0.0));
            Assert.Null(Provider(initial: null).BodyOrientation(Kerbin, 0.0));
            Assert.Null(Provider().BodyOrientation(7, 0.0));
            Assert.Null(((IBodyOrientationProvider)new KeplerProvider()).BodyOrientation(Kerbin, 0.0));
        }

        [Fact]
        public void AFarGameTimeKeepsAUnitQuaternion()
        {
            var q = Provider().BodyOrientation(Kerbin, 1.0e12)!.Value;
            Assert.Equal(1.0, (q.X * q.X) + (q.Y * q.Y) + (q.Z * q.Z) + (q.W * q.W), 12);
        }
    }
}
