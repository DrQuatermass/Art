from django.db import models


class GpsZone(models.Model):
    name = models.CharField(max_length=200)
    description = models.TextField(blank=True)
    latitude = models.FloatField(null=True, blank=True)
    longitude = models.FloatField(null=True, blank=True)
    radius_meters = models.FloatField(null=True, blank=True)

    def __str__(self) -> str:
        return f"{self.id} - {self.name}"


class ZoneObject(models.Model):
    FEATURE_ORB = "ORB"
    FEATURE_AKAZE = "AKAZE"

    FEATURE_CHOICES = [
        (FEATURE_ORB, "ORB"),
        (FEATURE_AKAZE, "AKAZE"),
    ]

    zone = models.OneToOneField(GpsZone, on_delete=models.CASCADE, related_name="object")
    reference_image_url = models.URLField()
    reference_width = models.PositiveIntegerField()
    reference_height = models.PositiveIntegerField()
    feature_type = models.CharField(max_length=10, choices=FEATURE_CHOICES, default=FEATURE_ORB)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self) -> str:
        return f"Object for zone {self.zone_id}"
