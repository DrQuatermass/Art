from rest_framework import serializers

from zones.models import ZoneObject


class ZoneObjectSerializer(serializers.ModelSerializer):
    class Meta:
        model = ZoneObject
        fields = [
            "zone",
            "reference_image_url",
            "reference_width",
            "reference_height",
            "feature_type",
            "updated_at",
        ]


class TelemetrySerializer(serializers.Serializer):
    gps_zone_id = serializers.IntegerField()
    found = serializers.BooleanField()
    bbox = serializers.ListField(child=serializers.FloatField(), required=False)
    corners = serializers.ListField(child=serializers.FloatField(), required=False)
    score = serializers.FloatField(required=False)
    fps = serializers.FloatField(required=False)
    device_info = serializers.JSONField(required=False)
