using System;
using UnityEngine;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class GimbalRestTests
    {
        private static Quaternion Turn(Vector3 axis, double degrees)
        {
            var half = degrees * Math.PI / 360.0;
            var s = (float)Math.Sin(half);
            return new Quaternion(axis.x * s, axis.y * s, axis.z * s, (float)Math.Cos(half));
        }

        private static void Near(Vector3 expected, Vector3 actual)
        {
            Assert.InRange((expected - actual).magnitude, 0f, 1e-5f);
        }

        [Theory]
        [InlineData(3.0)]
        [InlineData(-3.0)]
        [InlineData(0.0)]
        public void ASwungNozzleReadsWhereItStandsCentred(double swing)
        {
            var parent = Turn(new Vector3(0, 0, 1), 40);
            var rest = Turn(new Vector3(1, 0, 0), 90);
            var pivot = new Vector3(5, 6, 7);
            var arm = new Vector3(0, 0.1f, 0.4f);
            var now = parent * rest * Turn(new Vector3(1, 0, 0), swing);
            var position = pivot + (now * arm);
            var axis = now * new Vector3(0, 0, 1);

            GimbalRest.Centre(new[] { new GimbalJoint(pivot, parent, now, rest) }, ref position, ref axis);

            Near(pivot + (parent * rest * arm), position);
            Near(parent * rest * new Vector3(0, 0, 1), axis);
        }

        [Fact]
        public void ANozzleUnderTwoGimbalsIsCentredOnBoth()
        {
            var body = Turn(new Vector3(0, 1, 0), 25);
            var outerRest = Turn(new Vector3(1, 0, 0), 10);
            var innerRest = Turn(new Vector3(0, 0, 1), -20);
            var outerPivot = new Vector3(1, 2, 3);
            var innerArm = new Vector3(0, -0.5f, 0.1f);
            var nozzleArm = new Vector3(0.05f, -0.3f, 0);
            var down = new Vector3(0, -1, 0);

            var outerNow = body * outerRest * Turn(new Vector3(1, 0, 0), 4);
            var innerPivot = outerPivot + (outerNow * innerArm);
            var innerNow = outerNow * innerRest * Turn(new Vector3(0, 0, 1), -5);
            var position = innerPivot + (innerNow * nozzleArm);
            var axis = innerNow * down;

            GimbalRest.Centre(
                new[]
                {
                    new GimbalJoint(innerPivot, outerNow, innerNow, innerRest),
                    new GimbalJoint(outerPivot, body, outerNow, outerRest),
                },
                ref position,
                ref axis);

            var outer = body * outerRest;
            var inner = outer * innerRest;
            Near(outerPivot + (outer * innerArm) + (inner * nozzleArm), position);
            Near(inner * down, axis);
        }
    }
}
